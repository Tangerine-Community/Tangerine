/**
 * ADR-125 D1: a device credential carries identity, never trust. Trust is read from the server-only store on
 * every request; a trust claim in a 90-day refresh token was a stale copy nothing should read.
 */
process.env.T_DEVICE_JWT_SECRET = 'secret-for-this-suite'
const jwt = require('jsonwebtoken')
const { issueDeviceCredential, refreshDeviceAccessToken, verifyDeviceAccessToken, verifyDeviceRefreshToken } = require('./device-credential')

const ids = { username: 'salma', userProfileId: 'p-1', deviceId: 'dev-1', groupId: 'group-b' }

test('admit: an issued credential still carries the identity claims', () => {
  const c = issueDeviceCredential(ids)
  expect(verifyDeviceAccessToken(c.accessToken)).toMatchObject(ids)
  expect(verifyDeviceRefreshToken(c.refreshToken)).toMatchObject(ids)
})

test('neither issued token carries a trust claim, even when the caller passes one', () => {
  const c = issueDeviceCredential({ ...ids, trustState: 'trusted' })
  expect(verifyDeviceAccessToken(c.accessToken)).not.toHaveProperty('trustState')
  expect(verifyDeviceRefreshToken(c.refreshToken)).not.toHaveProperty('trustState')
})

test('a refresh token issued before this change, with a trust claim, yields an access token without it', () => {
  const legacy = jwt.sign({ ...ids, trustState: 'trusted', type: 'device_refresh' }, 'secret-for-this-suite',
    { issuer: process.env.T_JWT_ISSUER || 'Tangerine', subject: ids.username, expiresIn: '1h' })
  const refreshed = refreshDeviceAccessToken(legacy, 'group-b')
  expect(verifyDeviceAccessToken(refreshed.accessToken)).toMatchObject(ids)
  expect(verifyDeviceAccessToken(refreshed.accessToken)).not.toHaveProperty('trustState')
})
