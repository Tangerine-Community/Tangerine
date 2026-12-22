/**
 * Group routes that deliberately skip the membership gate, each with the axis that scopes it instead
 * (`group-route-guard.spec.js` fails on unlisted or stale routes). Do not add `upload-token` or
 * `review-owed` entries.
 */
module.exports = [
  // ── pre-authentication ────────────────────────────────────────────────────────────────────
  {
    method: 'USE',
    path: '/app/:group/',
    axis: 'pre-authentication',
    reason: 'Serves the editor single-page shell itself. No group data is read; the app authenticates after it loads.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/device/:deviceId/credential/refresh',
    axis: 'pre-authentication',
    reason: 'Exchanges a refresh token for an access token and self-verifies that token; there is no session yet to check membership against.'
  },

  // ── public-access-code ────────────────────────────────────────────────────────────────────
  {
    method: 'POST',
    path: '/onlineSurvey/login/:groupId/:accessCode',
    axis: 'public-access-code',
    reason: 'Online surveys are public by design and scoped by the access code in the URL; throttled by authLimiter.'
  },
  {
    method: 'POST',
    path: '/onlineSurvey/saveResponse/:groupId/:formId',
    axis: 'public-access-code',
    reason: 'Public survey submission, scoped by hasSurveyUploadKey rather than by user membership.'
  },
  {
    method: 'POST',
    path: '/onlineSurvey/media/:groupId/:formId/:responseId/:inputName/:part',
    axis: 'public-access-code',
    reason: 'Public survey media (photo/video/audio), staged before saveResponse. Scoped by hasSurveyUploadKey (the survey upload key) and, for a locked survey, the survey login; throttled per IP by surveyMediaLimiter; per-file caps by input kind; a per-group staging quota; stored names are built by the server only.'
  },

  // ── upload-token ──────────────────────────────────────────────────────────────────────────
  {
    method: 'POST',
    path: '/api/:groupId/upload-check',
    axis: 'upload-token',
    reason: 'Device sync pre-check on the legacy sync path; requires the upload token.'
  },
  {
    method: 'POST',
    path: '/api/:groupId/upload',
    axis: 'upload-token',
    reason: 'Device sync upload on the legacy sync path; requires the upload token. Registered twice behind the T_UPLOAD_WITHOUT_UPDATING_REV switch.'
  },

  // ── device-token ──────────────────────────────────────────────────────────────────────────
  {
    method: 'USE',
    path: '/app/:group/client-media-upload',
    axis: 'device-token',
    reason: 'Tablets post collected media with a device or upload token; there is no user session on this path.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/device/:deviceId/credential/issue',
    axis: 'device-token',
    reason: 'Device enrolment: presents a device or upload token to obtain a credential, before any user identity exists.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/device/:deviceId/account/login',
    axis: 'device-token',
    reason: 'Cross-device account sign-in from a device token; the account itself grants no rights, data still gates on trust.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/device/:deviceId/account/change-password',
    axis: 'device-token',
    reason: 'Rotation of an admin-set temporary password from the device, before the session that would carry membership exists.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/registration/code-precheck',
    axis: 'device-token',
    reason: 'Self-registration wizard validates an entry code from the device; creates nothing and reveals no group data.'
  },
  {
    method: 'GET',
    path: '/app/:groupId/registration/config',
    axis: 'device-token',
    reason: 'Registration governance the wizard reads live; never returns the entry code itself.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/registration/config',
    axis: 'device-token',
    reason: 'Same read as the GET, offered as POST for client transport flexibility; never returns the entry code itself.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/registration/claim',
    axis: 'device-token',
    reason: 'Resolves a personal QR token or claim code to a pre-created profile from the device; creates nothing.'
  },
  {
    method: 'GET',
    path: '/app/:groupId/device/:deviceId/lock-state',
    axis: 'device-token',
    reason: 'Device polls its own lock state with its device token; a user session is exactly what a locked device may not have.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/device/:deviceId/lock-drain-complete',
    axis: 'device-token',
    reason: 'Device reports that its drain finished, on the same device-token axis as the lock poll.'
  },
  {
    method: 'GET',
    path: '/app/:groupId/account/username-available',
    axis: 'device-token',
    reason: 'Registration wizard availability check from the device; answers a boolean and no group data.'
  },
  {
    method: 'GET',
    path: '/app/:groupId/device/:deviceId/account/status',
    axis: 'device-token',
    reason: 'Device reads the state of its own bound account with its device token.'
  },
  {
    method: 'GET',
    path: '/app/:groupId/device/:deviceId/reset-state',
    axis: 'device-token',
    reason: 'Device polls whether an admin requested a reset; must work on a device with no signed-in user.'
  },
  {
    method: 'POST',
    path: '/app/:groupId/device/:deviceId/reset-acknowledge',
    axis: 'device-token',
    reason: 'Device acknowledges a completed reset, on the same device-token axis as the reset poll.'
  },

  // -- self-scoped -----------------------------------------------------------------------------
  {
    method: 'GET',
    path: '/users/groupPermissionsByGroupName/:groupName',
    axis: 'self-scoped',
    reason: 'Reviewed 2026-08-26 and sound. It reads req.user.name and returns only the permissions of the CALLER for the named group, so a non-member gets an empty set. A membership gate would add nothing.'
  },

  // -- upload-token (review-owed until 2026-08-26; the three short-code reads were removed 2026-11-16) --
  {
    method: 'POST',
    path: '/upload/:groupId',
    axis: 'upload-token',
    reason: 'Legacy upload path behind T_LEGACY. It had no token check of any kind, so a caller who knew a group id could write to its database; it now requires the upload token, exactly as /api/:groupId/upload always has.'
  }
]
