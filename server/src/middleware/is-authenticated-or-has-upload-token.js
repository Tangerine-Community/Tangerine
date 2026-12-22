const isAuthenticated = require('./is-authenticated.js')
const { belongsToGroup } = require('./permitted.js')

const { definePolicy } = require('../security/policy.js');
const { admitUploadTokenToGroup } = require('../security/group-exists.js');
const { hasSiteUploadToken } = require('../security/site-upload-token.js');

module.exports = definePolicy({ name: 'session-or-site-upload-token', scope: 'site-wide', proof: 'security/policy-conformance.spec.js',
  describe: 'The platform-wide upload token, OR a session that belongs to the route group. Site-wide through the upload-token branch only.' },
function (req, res, next) {
  if (hasSiteUploadToken(req)) {
    return admitUploadTokenToGroup(req, res, next)
  }
  // The session branch must not be site-wide: every route on this axis names a group, and a session
  // for any other group used to read it (GET /api/:groupId/:docId, including the `groups` database).
  return isAuthenticated(req, res, () => belongsToGroup(req, res, next))
}
);
