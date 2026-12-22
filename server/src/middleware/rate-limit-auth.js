/**
 * Brute-force throttle for the credential endpoints. None of /login, the account logins, the online
 * survey login or the password-reset/change verbs were rate limited, so an attacker could try
 * passwords as fast as the network allowed. This caps attempts per client IP over a window.
 *
 * Two limiters, because the two shapes of abuse differ:
 *   - authLimiter  : login / credential-verify endpoints (guessing a password).
 *   - resetLimiter : password reset / change endpoints (abusing the reset path).
 *   - rosterWriteLimiter / rosterReadLimiter : the roster import and review endpoints. A DIFFERENT shape
 *     of abuse and the only one here that is not about credentials: these routes are authenticated, so
 *     nobody is guessing anything -- what they are is EXPENSIVE. Each import accepts a 50mb body and up to
 *     20000 rows, and an apply that changes one status triggers the four-step reconcile over the whole
 *     group. A single authorised operator with a retry loop is therefore a denial of service against
 *     every tablet syncing at the time, without doing anything they lack the permission for. Keyed on the
 *     USER, not the IP: a district office is one NAT with many legitimate operators behind it, and the
 *     thing worth budgeting is the actor.
 *
 * Tunable via env (all optional) so a deployment behind a shared NAT can loosen without a code change:
 *   T_RATE_LIMIT_WINDOW_MS   (default 15 min)
 *   T_RATE_LIMIT_MAX         (default 20 login attempts / window / IP)
 *   T_RATE_LIMIT_RESET_MAX   (default 10 reset attempts / window / IP)
 *   T_RATE_LIMIT_REGISTRATION_MAX (default 5000 registration-door attempts / reg. window / IP)
 *   T_RATE_LIMIT_REGISTRATION_WINDOW_MS (default 5 min — the registration doors only)
 *   T_RATE_LIMIT_ROSTER_WRITE_MAX (default 30 imports / window / user)
 *   T_RATE_LIMIT_ROSTER_READ_MAX  (default 300 reads / window / user)
 *   T_RATE_LIMIT_FORM_SHARING_READ_MAX  (default 300 reads / window / user)
 *   T_RATE_LIMIT_FORM_SHARING_WRITE_MAX (default 10 copies or key entries / window / user)
 *   T_SURVEY_MEDIA_RATE      (default 60 online-survey media files / window / IP)
 * Set T_RATE_LIMIT_DISABLED=true to turn it off entirely (e.g. a load test).
 *
 * Every one of these was documented as tunable long before any of them was forwarded into the
 * container by start.sh, so setting one in config.sh did nothing. `registration-throttle.spec.js`
 * now asserts the `--env` lines exist; add one there too if you add a variable here.
 *
 * ponytail: keyed on IP via the library default. Behind a proxy, `app.set('trust proxy', …)` must be
 * set for the real client IP to be seen — otherwise every request keys to the proxy IP and the whole
 * server shares one bucket. Left to deployment config; noted, not solved here.
 */
const rateLimit = require('express-rate-limit')

const DISABLED = String(process.env.T_RATE_LIMIT_DISABLED || '').toLowerCase() === 'true'
const windowMs = parseInt(process.env.T_RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000
const loginMax = parseInt(process.env.T_RATE_LIMIT_MAX, 10) || 20
const resetMax = parseInt(process.env.T_RATE_LIMIT_RESET_MAX, 10) || 10
// Registration doors (entry-code precheck, claim resolve, credential issue): own budget and window, since a
// school is one NAT address and the precheck fires on a 600ms debounce while typing.
// Keep the window separate from the login limiter, or the password-guessing budget would treble.
const registrationMax = parseInt(process.env.T_RATE_LIMIT_REGISTRATION_MAX, 10) || 5000
const registrationWindowMs = parseInt(process.env.T_RATE_LIMIT_REGISTRATION_WINDOW_MS, 10) || 5 * 60 * 1000
const rosterWriteMax = parseInt(process.env.T_RATE_LIMIT_ROSTER_WRITE_MAX, 10) || 90
const rosterReadMax = parseInt(process.env.T_RATE_LIMIT_ROSTER_READ_MAX, 10) || 900
// Form sharing: a preview costs three library calls, a copy downloads up to 350 MB. Per user, like the
// roster. 300 reads is a busy browsing session; 10 writes is ten copies or key entries a quarter hour.
const formSharingReadMax = parseInt(process.env.T_RATE_LIMIT_FORM_SHARING_READ_MAX, 10) || 300
const formSharingWriteMax = parseInt(process.env.T_RATE_LIMIT_FORM_SHARING_WRITE_MAX, 10) || 10
// XLSForm import/export: export builds a workbook per form, a dry run converts every uploaded file, a real
// import writes forms. Per user; the dry run has its own read-sized budget so checking never spends the write one.
const xlsformReadMax = parseInt(process.env.T_RATE_LIMIT_XLSFORM_READ_MAX, 10) || 300
const xlsformCheckMax = parseInt(process.env.T_RATE_LIMIT_XLSFORM_CHECK_MAX, 10) || 120
const xlsformWriteMax = parseInt(process.env.T_RATE_LIMIT_XLSFORM_WRITE_MAX, 10) || 10
// Online-survey media: a public route, so per IP. One response is a handful of files (a photo, a few
// recording parts); 60 a window is a busy respondent, not a flood of 260 MB uploads.
const surveyMediaMax = parseInt(process.env.T_SURVEY_MEDIA_RATE, 10) || 60

// A pass-through when disabled, so callers can mount it unconditionally.
const passThrough = (req, res, next) => next()

// Loopback is exempt: the server logs itself in over loopback to mint a user1 token, and counting those
// calls exhausts the budget. Behind a proxy an attacker is never on loopback, so the throttle holds.
const isLoopback = (ip) => ip === '::1' || ip === '127.0.0.1' || ip === '::ffff:127.0.0.1'

function make (max, { perUser = false, message, window = windowMs } = {}) {
  if (DISABLED) return passThrough
  return rateLimit({
    windowMs: window,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    // Per-USER keying falls back to the IP for an unauthenticated request. It must never fall back to a
    // CONSTANT: one shared bucket would let any single caller exhaust the budget for everyone, which is
    // the denial of service the limiter is meant to prevent rather than cause.
    keyGenerator: perUser
      ? (req) => `u:${(req.user && (req.user.name || req.user.username)) || `ip:${req.ip}`}`
      : undefined,
    // The library's trust-proxy warning is about IP keying, and it fires on EVERY request with a full
    // stack trace. A per-user bucket does not key on the IP, so the warning does not apply -- silenced for
    // those only, and left on for the IP-keyed credential limiters where it is a real deployment note.
    validate: perUser ? { trustProxy: false } : undefined,
    skip: (req) => isLoopback(req.ip),
    // Do not leak whether the account exists — a uniform message for the throttle.
    message: message || { data: 'Too many attempts, please try again later.' },
    handler: (req, res, next, options) => res.status(options.statusCode).send(options.message)
  })
}

const rosterMessage = code => ({
  ok: false,
  code,
  message: 'Too many roster requests from this account in a short time. These endpoints scan the whole ' +
    'group, so they are budgeted per user; wait a few minutes and try again.'
})
const xlsformMessage = {
  ok: false,
  code: 'XLSFORM_RATE_LIMITED',
  message: 'Too many XLSForm requests from this account in a short time; wait a few minutes and try again.'
}
const formSharingMessage = {
  ok: false,
  code: 'FORM_SHARING_RATE_LIMITED',
  message: 'Too many shared-form requests from this account in a short time; wait a few minutes and try again.'
}

module.exports = {
  authLimiter: make(loginMax),
  resetLimiter: make(resetMax),
  registrationLimiter: make(registrationMax, {
    window: registrationWindowMs,
    message: { data: 'Too many registration attempts from this network, please try again later.' }
  }),
  rosterWriteLimiter: make(rosterWriteMax, { perUser: true, message: rosterMessage('ROSTER_RATE_LIMITED') }),
  rosterReadLimiter: make(rosterReadMax, { perUser: true, message: rosterMessage('ROSTER_READ_RATE_LIMITED') }),
  formSharingReadLimiter: make(formSharingReadMax, { perUser: true, message: formSharingMessage }),
  formSharingWriteLimiter: make(formSharingWriteMax, { perUser: true, message: formSharingMessage }),
  xlsformReadLimiter: make(xlsformReadMax, { perUser: true, message: xlsformMessage }),
  xlsformCheckLimiter: make(xlsformCheckMax, { perUser: true, message: xlsformMessage }),
  xlsformWriteLimiter: make(xlsformWriteMax, { perUser: true, message: xlsformMessage }),
  surveyMediaLimiter: make(surveyMediaMax, { message: { data: 'Too many uploads, please try again later.' } })
}
