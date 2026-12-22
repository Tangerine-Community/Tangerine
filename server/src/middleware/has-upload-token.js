const log = require('tangy-log').log

const { definePolicy } = require('../security/policy.js');
const { admitUploadTokenToGroup } = require('../security/group-exists.js');
const { hasSiteUploadToken } = require('../security/site-upload-token.js');

module.exports = definePolicy({ name: 'site-upload-token', scope: 'site-wide', proof: 'security/policy-conformance.spec.js',
  describe: 'The legacy sync upload token (T_UPLOAD_TOKEN), for a group that exists.' },
function (req, res, next) {
  if (hasSiteUploadToken(req)) {
    return admitUploadTokenToGroup(req, res, next);
  }
  let errorMessage = `Permission denied at ${req.url}`;
  log.warn(errorMessage)
  res.status(401).send(errorMessage)
}
);
