const jwt = require('jsonwebtoken');
const issuer = process.env.T_JWT_ISSUER || 'Tangerine';
const expiresIn = process.env.T_JWT_EXPIRES_IN || '1h';

// Persistent web-session secret: env var -> persisted file under /tangerine/groups/ -> ephemeral with a warning.
// Keep it separate from T_DEVICE_JWT_SECRET (different lifetime and threat model); never merge them.
// A deactivated operator's token stays valid until it expires (T_JWT_EXPIRES_IN); no per-request isActive check.
const fs = require('fs')
const SESSION_JWT_SECRET_FILE = process.env.T_SESSION_JWT_SECRET_FILE || '/tangerine/groups/.session-jwt-secret'
let jwtTokenSecret = process.env.T_SESSION_JWT_SECRET
if (!jwtTokenSecret) {
  try {
    if (fs.existsSync(SESSION_JWT_SECRET_FILE)) {
      jwtTokenSecret = fs.readFileSync(SESSION_JWT_SECRET_FILE, 'utf8').trim()
    }
  } catch (e) { /* fall through to generate */ }
  if (!jwtTokenSecret) {
    jwtTokenSecret = require('crypto').randomBytes(256).toString('base64')
    try {
      fs.writeFileSync(SESSION_JWT_SECRET_FILE, jwtTokenSecret, { mode: 0o600 })
      // eslint-disable-next-line no-console
      console.warn('[auth-utils] T_SESSION_JWT_SECRET is not set; generated and persisted a secret to ' +
        SESSION_JWT_SECRET_FILE + '. Operator sessions will survive a restart. Set T_SESSION_JWT_SECRET ' +
        'explicitly in production if you prefer to manage it via config.')
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[auth-utils] T_SESSION_JWT_SECRET is not set and the persistent secret file (' +
        SESSION_JWT_SECRET_FILE + ') could not be written (' + e.message + '); using an EPHEMERAL ' +
        'secret. Every operator will be logged out on the next restart. Set T_SESSION_JWT_SECRET.')
    }
  }
}

const createLoginJWT = ({ username, permissions, userProfileId }) => {
  const signingOptions = {
    expiresIn,
    issuer,
    subject: username,
  };
  // userProfileId is optional. The online-survey login signs it so responses saved
  // via /group-responses/update can be attributed to the user-profile doc (CSV and
  // reporting join on tangerineModifiedByUserId === user-profile _id).
  const payload = userProfileId ? { username, permissions, userProfileId } : { username, permissions };
  return jwt.sign(payload, jwtTokenSecret, signingOptions);
};

// Online-survey logins get their own issuer: every session check verifies `issuer` exactly, so a survey
// token fails them all; only saveResponse reads it.
const surveyIssuer = `${issuer}:online-survey`

// `username` (the access code) and empty `permissions` are the survey app's contract: it stores them
// and logs in again with the code to extend. Harmless here, because no session check accepts this issuer.
const createSurveyJWT = ({ accessCode, groupId, userProfileId }) =>
  jwt.sign({ kind: 'survey', username: accessCode, permissions: { groupPermissions: [], sitewidePermissions: [] }, groupId, userProfileId }, jwtTokenSecret,
    { expiresIn, issuer: surveyIssuer, subject: `survey:${userProfileId}` })

/** The claims of a valid, unexpired survey login, or undefined. Never accepts a session token. */
const verifySurveyJWT = (token) => {
  try {
    const claims = jwt.verify(token, jwtTokenSecret, { issuer: surveyIssuer })
    return claims && claims.kind === 'survey' ? claims : undefined
  } catch (error) {
    return undefined
  }
}

const verifyJWT = (token) => {
  try {
    const jwtPayload = jwt.verify(token, jwtTokenSecret, { issuer });
    return !!jwtPayload;
  } catch (error) {
    return false;
  }
};

const decodeJWT = (token) => {
  try {
    const jwtPayload = jwt.verify(token, jwtTokenSecret, { issuer });
    return jwtPayload;
  } catch (error) {
    return undefined;
  }
};

// --- httpOnly session cookie ---------------------------------------------------------------------
// The server is the sole authority on the session cookie: httpOnly, Path=/ (downloads carry it),
// SameSite (CSRF), Secure behind https, expiring with the token.
const cookieOpts = () => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.T_PROTOCOL === 'https',
  path: '/',
});

// ms until the token expires, from the signed token itself (exp/iat are seconds).
const tokenMaxAgeMs = (token) => {
  try {
    const d = jwt.decode(token);
    if (d && d.exp && d.iat) return (d.exp - d.iat) * 1000;
  } catch (e) { /* fall through */ }
  return undefined;
};

// absolute expiry (ms epoch) for the client to drive its session-timeout warning WITHOUT reading the
// token — the exp claim is not a secret, the signature is what matters and stays httpOnly.
const tokenExpiry = (token) => {
  try {
    const d = jwt.decode(token);
    if (d && d.exp) return d.exp * 1000;
  } catch (e) { /* fall through */ }
  return null;
};

const setAuthCookie = (res, token) => {
  const maxAge = tokenMaxAgeMs(token);
  res.cookie('Authorization', token, maxAge ? { ...cookieOpts(), maxAge } : cookieOpts());
};

const clearAuthCookie = (res) => {
  res.clearCookie('Authorization', cookieOpts());
};

module.exports = {
  createLoginJWT,
  createSurveyJWT,
  verifySurveyJWT,
  decodeJWT,
  verifyJWT,
  setAuthCookie,
  clearAuthCookie,
  tokenExpiry,
};
