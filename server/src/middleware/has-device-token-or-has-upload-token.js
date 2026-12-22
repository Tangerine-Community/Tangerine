/**
 * "A device enrolled in THIS group, or the server-to-server upload token."
 * Identity (group, device) comes from the route path, never a header; a header may carry only the secret.
 * The group id is validated before it becomes part of a database URL.
 */
const PouchDB = require("pouchdb");
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log
const { isSafeGroupId } = require('../util/safe-names.js')

const { definePolicy } = require('../security/policy.js');
const { admitUploadTokenToGroup } = require('../security/group-exists.js');
const { hasSiteUploadToken } = require('../security/site-upload-token.js');

module.exports = definePolicy({ name: 'device-in-group-or-site-upload-token', scope: 'site-wide', proof: 'security/device-token-group-binding.spec.js',
  describe: 'A device enrolled in THIS group (group taken from the route, never a header) OR the platform-wide upload token. The device branch is group-bound; the token branch is not, which is what makes the scope site-wide.' },
async function (req, res, next) {
  // The upload token is a server-to-server secret and is group-independent by design.
  if (hasSiteUploadToken(req)) {
    return admitUploadTokenToGroup(req, res, next);
  }

  // The route decides which group and which device this request is about. Falling back to a header
  // would reopen exactly the hole above, so an absent route parameter is a refusal.
  const groupId = req.params && (req.params.groupId || req.params.group)
  const deviceId = req.params && req.params.deviceId
  if (!isSafeGroupId(groupId)) {
    log.warn(`Permission denied at ${req.url}: no valid group in the route`)
    return res.status(400).send({ error: 'invalid_group' })
  }

  // Some routes behind this gate name a group but no device (registration pre-checks, the media
  // upload). Those still have to prove a device, so the client sends its id in a header — but it is
  // only ever used to look up a device document IN THIS GROUP, never to choose a group.
  const claimedDeviceId = deviceId || req.header('deviceId')
  const deviceToken = req.header('deviceToken')
  if (!claimedDeviceId || !deviceToken) {
    log.warn(`Permission denied at ${req.url}: no device credential presented`)
    return res.status(401).send({ error: 'missing_device_credential' })
  }

  let device
  try {
    device = await new PouchDB(couchUrl(`${groupId}-devices`)).get(claimedDeviceId)
  } catch (e) {
    // A missing device document is a failed authentication, not a server fault: returning 500 told a
    // caller probing device ids apart from one presenting a wrong token.
    log.warn(`Permission denied at ${req.url}: no device ${claimedDeviceId} in ${groupId}`)
    return res.status(401).send({ error: 'unknown_device' })
  }

  // Only a device document may authenticate a device: `user-trust:<id>` docs carry a `token` too.
  // A legacy device doc has no `type`, so absence is accepted.
  const isDeviceDoc = !device.type || device.type === 'improved-device' || device.collection === 'Device'
  if (!isDeviceDoc || !device.token || device.token !== deviceToken) {
    log.warn(`Permission denied at ${req.url}`)
    return res.status(401).send({ error: 'invalid_device_credential' })
  }

  return next();
}
);
