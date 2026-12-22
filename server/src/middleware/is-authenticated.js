const log = require('tangy-log').log;
const { verifyJWT, decodeJWT } = require('../auth-utils');
// CSRF: the cookie credential is ambient and text/plain POSTs skip CORS preflight, so the origin
// check lives here once, where the cookie is accepted, not on a per-route list.
const { cookieRequestFromThisSite, refuseOrigin } = require('../security/same-origin.js');
const { definePolicy } = require('../security/policy.js');

module.exports = definePolicy({ name: 'session', scope: 'self-only', proof: 'security/policy-conformance.spec.js',
  describe: 'Proves a valid user session. Never looks at the group in the URL.' },
function(req, res, next) {
  const headerToken = req.headers.authorization
  const cookieToken = req.cookies && req.cookies.Authorization
  const token = headerToken || cookieToken
  const errorMessage = `Permission denied at ${req.url}`;
  // A credential in the HEADER is exempt: page script cannot set that header cross-origin without
  // triggering a preflight, so it is not ambient and not a CSRF vector. Only the cookie is. Checked
  // BEFORE the signature so a hostile page learns nothing about whether a session exists.
  // Run-5 #13: the cookie alone must show it comes from this site (rule and old-browser fallback in same-origin.js).
  if (!headerToken && cookieToken && !cookieRequestFromThisSite(req)) {
    return refuseOrigin(req, res)
  }
  if (token && verifyJWT(token)) {
    const { username, permissions:{sitewidePermissions = [], groupPermissions = [], memberships = []} } = decodeJWT(token);
    if (!username) {
      log.warn(errorMessage);
      res.status(401).send(errorMessage);
    } else {
      req.user = {};
      req.user.name = username;
      req.user.sitewidePermissions = sitewidePermissions;
      req.user.groupPermissions = groupPermissions;
      // The stable "which groups may I access" set, populated at login and present in the bootstrap
      // token before any group is scoped in. belongsToGroup reads this; permitOnGroupIf reads the
      // volatile per-group groupPermissions. Keeping them apart is the access-vs-permission split.
      req.user.memberships = memberships;
      // The site super-admin (T_USER1) carries every sitewide permission but an EMPTY groupPermissions,
      // so a per-group membership check would wrongly deny it. Stamp the authoritative flag here — same
      // definition auth.js isSuperAdmin uses — so the group gates can bypass membership for it.
      req.user.isSuperAdmin = username === process.env.T_USER1;
      next();
    }
  } else {
    log.warn(errorMessage);
    res.status(401).send(errorMessage);
  }
}
);
