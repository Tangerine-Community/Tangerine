/**
 * Routes that deliberately run with no authentication middleware (companion to `group-route-exemptions.js`, which asks if a request is bound to one group).
 * `group-route-guard.spec.js` fails on an unauthenticated route not listed here, and on a stale entry.
 * Axes: static, is-the-credential (where a credential is presented or discarded), self-scoped, public-by-design.
 */
module.exports = [
  // ── static ───────────────────────────────────────────────────────────────────────────────────
  { method: 'USE', path: '/', axis: 'static', reason: 'Static asset root. Serves files from disk and reads no group data.' },
  { method: 'USE', path: '/client', axis: 'static', reason: 'The PWA bundle itself. Devices fetch it before any login exists.' },
  { method: 'USE', path: '/client/', axis: 'static', reason: 'The PWA bundle, trailing-slash form of the mount above.' },
  { method: 'USE', path: '/releases/', axis: 'static', reason: 'Published PWA releases; a release is public by construction — devices fetch it before any login.' },
  {
    method: 'GET',
    path: '/custom-login-markup',
    axis: 'static',
    reason: 'Branding markup for the login screen itself, rendered before anyone can be authenticated.'
  },
  {
    method: 'GET',
    path: '/version',
    axis: 'static',
    reason: 'Returns T_VERSION. Clients check it to decide whether to update, before signing in.'
  },

  // ── is-the-credential ────────────────────────────────────────────────────────────────────────
  {
    method: 'POST',
    path: '/login',
    axis: 'is-the-credential',
    reason: 'This route IS authentication. Throttled by authLimiter.'
  },
  {
    method: 'POST',
    path: '/logout',
    axis: 'is-the-credential',
    reason: 'Discards the session cookie. Requiring a valid session to log out would strand a user holding an expired one.'
  },

  // ── self-scoped ──────────────────────────────────────────────────────────────────────────────
  {
    method: 'GET',
    path: '/login/validate/:userName',
    axis: 'self-scoped',
    reason: 'Compares the path parameter to req.user and answers a boolean. With no session it answers {valid:false}; it reveals nothing about whether the named user exists.'
  },

  // -- public-by-design -------------------------------------------------------------------------
  // These three also appear in group-route-exemptions.js; a route that is neither group-bound nor authenticated needs a reason in both.
  {
    method: 'POST',
    path: '/onlineSurvey/login/:groupId/:accessCode',
    axis: 'public-by-design',
    reason: 'Online surveys are meant to be answered by the public; the access code in the URL is the scope. Throttled by authLimiter.'
  },
  {
    method: 'USE',
    path: '/app/:group/',
    axis: 'static',
    reason: 'Serves the editor single-page shell. No group data is read; the app authenticates after it loads.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/device/:deviceId/credential/refresh',
    axis: 'is-the-credential',
    reason: 'Exchanges a refresh token for an access token and verifies that token itself. Requiring a credential first would be circular.'
  }
]
