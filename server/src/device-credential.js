/**
 * Per-user device credential issuer: a 24h access token plus a 90d refresh token, signed with a persistent secret.
 * Distinct from auth-utils.js (per-process secret, web session). Carries identity only; sync scope is resolved server-side.
 */
const jwt = require('jsonwebtoken')

const ISSUER = process.env.T_JWT_ISSUER || 'Tangerine'
const ACCESS_EXPIRES_IN = process.env.T_DEVICE_ACCESS_TOKEN_EXPIRES_IN || '24h'
const REFRESH_EXPIRES_IN = process.env.T_DEVICE_REFRESH_TOKEN_EXPIRES_IN || '90d'

// Persistent secret: set T_DEVICE_JWT_SECRET in production. Otherwise a generated secret is persisted to a
// durable file; a per-process secret would invalidate every field device's token on restart.
const fs = require('fs')
const DEVICE_JWT_SECRET_FILE = process.env.T_DEVICE_JWT_SECRET_FILE || '/tangerine/groups/.device-jwt-secret'
let deviceJwtSecret = process.env.T_DEVICE_JWT_SECRET
if (!deviceJwtSecret) {
  try {
    if (fs.existsSync(DEVICE_JWT_SECRET_FILE)) {
      deviceJwtSecret = fs.readFileSync(DEVICE_JWT_SECRET_FILE, 'utf8').trim()
    }
  } catch (e) { /* fall through to generate */ }
  if (!deviceJwtSecret) {
    deviceJwtSecret = require('crypto').randomBytes(256).toString('base64')
    try {
      fs.writeFileSync(DEVICE_JWT_SECRET_FILE, deviceJwtSecret, { mode: 0o600 })
      // eslint-disable-next-line no-console
      console.warn('[device-credential] T_DEVICE_JWT_SECRET is not set; generated and persisted a ' +
        'secret to ' + DEVICE_JWT_SECRET_FILE + '. It will survive restarts. Set T_DEVICE_JWT_SECRET ' +
        'explicitly in production if you prefer to manage it via config.')
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[device-credential] T_DEVICE_JWT_SECRET is not set and the persistent secret file ' +
        '(' + DEVICE_JWT_SECRET_FILE + ') could not be written (' + e.message + '); using an EPHEMERAL ' +
        'secret. Device tokens will NOT survive a restart. Set T_DEVICE_JWT_SECRET in production.')
    }
  }
}

const TYPE_ACCESS = 'device_access'
const TYPE_REFRESH = 'device_refresh'

/** Seconds-from-epoch expiry that jsonwebtoken will stamp, for convenience of the caller. */
function expiryFromNow (expiresIn) {
  // jsonwebtoken accepts a number (seconds) or a zeit/ms string; we only need an ISO hint for
  // the client, so decode after signing rather than re-parsing the string here.
  return expiresIn
}

/**
 * Mint a fresh access+refresh credential at a trust event (registration success or admin
 * activation). Identity only: no trust claim (ADR-125 D1), trust is read from the store on every request.
 */
function issueDeviceCredential ({ username, userProfileId, deviceId, groupId }) {
  // `groupId` binds the credential to the group that issued it: one secret signs for every group on
  // the server, so without it a credential from group A was accepted wherever its user was trusted.
  const base = groupId ? { username, userProfileId, deviceId, groupId } : { username, userProfileId, deviceId }
  const accessToken = jwt.sign({ ...base, type: TYPE_ACCESS }, deviceJwtSecret, {
    issuer: ISSUER, subject: username, expiresIn: ACCESS_EXPIRES_IN
  })
  const refreshToken = jwt.sign({ ...base, type: TYPE_REFRESH }, deviceJwtSecret, {
    issuer: ISSUER, subject: username, expiresIn: REFRESH_EXPIRES_IN
  })
  const accessPayload = jwt.decode(accessToken)
  const refreshPayload = jwt.decode(refreshToken)
  return {
    accessToken,
    refreshToken,
    accessExpiresAt: accessPayload && accessPayload.exp ? new Date(accessPayload.exp * 1000).toISOString() : null,
    refreshExpiresAt: refreshPayload && refreshPayload.exp ? new Date(refreshPayload.exp * 1000).toISOString() : null,
    accessExpiresIn: expiryFromNow(ACCESS_EXPIRES_IN),
    refreshExpiresIn: expiryFromNow(REFRESH_EXPIRES_IN)
  }
}

function verify (token, expectedType) {
  try {
    const payload = jwt.verify(token, deviceJwtSecret, { issuer: ISSUER })
    if (payload && payload.type === expectedType) {
      return payload
    }
    return null
  } catch (e) {
    return null
  }
}

/** Verify a device ACCESS token (used to authorize sync). Returns payload or null. */
function verifyDeviceAccessToken (token) {
  return verify(token, TYPE_ACCESS)
}

/** Verify a device REFRESH token (used to mint a new access token). Returns payload or null. */
function verifyDeviceRefreshToken (token) {
  return verify(token, TYPE_REFRESH)
}

/**
 * Silent refresh: given a valid refresh token, mint a new access token (refresh token is NOT
 * rotated here — rotation, if desired, is a policy choice for the endpoint). Returns null if
 * the refresh token is invalid/expired (⇒ user must re-authenticate).
 */
function refreshDeviceAccessToken (refreshToken, groupId) {
  const payload = verifyDeviceRefreshToken(refreshToken)
  if (!payload) {
    return null
  }
  const { username, userProfileId, deviceId } = payload
  // The caller has already established (credentialIsForGroup) that the refresh token belongs to
  // `groupId`; a legacy group-less refresh token comes out as a group-bound access token.
  const group = payload.groupId || groupId
  const claims = group ? { username, userProfileId, deviceId, groupId: group } : { username, userProfileId, deviceId }
  const accessToken = jwt.sign({ ...claims, type: TYPE_ACCESS },
    deviceJwtSecret, { issuer: ISSUER, subject: username, expiresIn: ACCESS_EXPIRES_IN })
  const accessPayload = jwt.decode(accessToken)
  return {
    accessToken,
    accessExpiresAt: accessPayload && accessPayload.exp ? new Date(accessPayload.exp * 1000).toISOString() : null
  }
}

// Credentials minted before the group claim existed carry no `groupId`. They are honoured until the
// longest of them (the 90-day refresh token) has run out, and only where the group can show it issued
// them. Override with T_DEVICE_GROUPLESS_TOKEN_CUTOFF (any Date.parse-able value).
const GROUPLESS_TOKEN_CUTOFF = Date.parse(process.env.T_DEVICE_GROUPLESS_TOKEN_CUTOFF || '2027-02-08T00:00:00Z')

/**
 * Was this verified credential payload issued for `groupId`?
 *
 * A group-bound payload answers by its claim; a group-less one only before the cutoff and when this group's
 * device row binds the user with `issuedAt` (trust alone is not enough). `readDevice(deviceId)` is injected.
 */
async function credentialIsForGroup (payload, groupId, readDevice) {
  if (!payload || !groupId) { return false }
  if (payload.groupId !== undefined) { return payload.groupId === groupId }
  if (!(Date.now() < GROUPLESS_TOKEN_CUTOFF) || !payload.deviceId || !payload.userProfileId) { return false }
  try {
    const device = await readDevice(payload.deviceId)
    return Array.isArray(device && device.authorizedUsers) &&
      device.authorizedUsers.some(u => u && u.userProfileId === payload.userProfileId && !!u.issuedAt)
  } catch (e) {
    // No row: this group never issued it. Any other failure is an outage, not a refusal: the caller
    // answers 503 so the tablet retries instead of treating its credential as invalid.
    if (e && (e.status === 404 || e.statusCode === 404)) { return false }
    throw Object.assign(new Error(`device_lookup_failed: ${(e && e.message) || e}`), { status: 503, code: 'device_lookup_failed' })
  }
}

module.exports = {
  credentialIsForGroup,
  GROUPLESS_TOKEN_CUTOFF,
  issueDeviceCredential,
  verifyDeviceAccessToken,
  verifyDeviceRefreshToken,
  refreshDeviceAccessToken,
  TYPE_ACCESS,
  TYPE_REFRESH
}
