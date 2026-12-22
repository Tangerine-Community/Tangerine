/**
 * A device credential is bound to the group that issued it (`groupId`).
 * A groupless legacy credential is accepted only where this group's server-only device row records it issued it,
 * and never after the cutoff.
 */
const { issueDeviceCredential, refreshDeviceAccessToken, verifyDeviceAccessToken, verifyDeviceRefreshToken,
  credentialIsForGroup, GROUPLESS_TOKEN_CUTOFF } = require('./device-credential')

const GROUP = 'group-b'
const ids = { username: 'salma', userProfileId: 'p-1', deviceId: 'dev-1', trustState: 'trusted' }
const deviceRow = (users) => async (deviceId) => {
  if (deviceId !== 'dev-1') { const e = new Error('missing'); e.status = 404; throw e }
  return { _id: 'dev-1', authorizedUsers: users }
}
const issuedHere = deviceRow([{ userProfileId: 'p-1', trustState: 'trusted', issuedAt: 1700000000000 }])

describe('the group claim on a device credential', () => {
  it('is stamped on both tokens at issue', () => {
    const c = issueDeviceCredential({ ...ids, groupId: GROUP })
    expect(verifyDeviceAccessToken(c.accessToken).groupId).toBe(GROUP)
    expect(verifyDeviceRefreshToken(c.refreshToken).groupId).toBe(GROUP)
  })

  it('is carried onto a refreshed access token', () => {
    const c = issueDeviceCredential({ ...ids, groupId: GROUP })
    expect(verifyDeviceAccessToken(refreshDeviceAccessToken(c.refreshToken, GROUP).accessToken).groupId).toBe(GROUP)
  })

  it('admits a credential issued for this group', async () => {
    expect(await credentialIsForGroup({ ...ids, groupId: GROUP }, GROUP, deviceRow([]))).toBe(true)
  })

  it('refuses a credential issued for another group, even if the device row here binds the user', async () => {
    expect(await credentialIsForGroup({ ...ids, groupId: 'group-a' }, GROUP, issuedHere)).toBe(false)
  })
})

describe('a credential issued before the group claim existed (transition)', () => {
  afterEach(() => jest.restoreAllMocks())

  it('is admitted where this group issued it to this device', async () => {
    expect(await credentialIsForGroup(ids, GROUP, issuedHere)).toBe(true)
  })

  it('is refused where this group never issued it (binding only awaiting, issuedAt null)', async () => {
    expect(await credentialIsForGroup(ids, GROUP, deviceRow([{ userProfileId: 'p-1', issuedAt: null }]))).toBe(false)
  })

  it('is refused where the device row here does not know the user', async () => {
    expect(await credentialIsForGroup(ids, GROUP, deviceRow([{ userProfileId: 'p-other', issuedAt: 1 }]))).toBe(false)
  })

  it('is refused where this group has no row for the device', async () => {
    expect(await credentialIsForGroup({ ...ids, deviceId: 'dev-unknown' }, GROUP, issuedHere)).toBe(false)
  })

  it('is refused after the cutoff, however it was issued', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(GROUPLESS_TOKEN_CUTOFF)
    expect(await credentialIsForGroup(ids, GROUP, issuedHere)).toBe(false)
  })

  it('is refreshed into a credential that carries the group', () => {
    // Issued with no groupId: the shape every credential minted before this change has.
    const c = issueDeviceCredential({ ...ids })
    expect(verifyDeviceRefreshToken(c.refreshToken).groupId).toBeUndefined()
    expect(verifyDeviceAccessToken(refreshDeviceAccessToken(c.refreshToken, GROUP).accessToken).groupId).toBe(GROUP)
  })
})

describe('credentialIsForGroup when the device row cannot be read', () => {
  const groupless = { ...ids }
  it('a missing row (404) is "not for this group"', async () => {
    expect(await credentialIsForGroup(groupless, GROUP, deviceRow([]).bind(null) && (async () => { const e = new Error('missing'); e.status = 404; throw e }))).toBe(false)
  })
  it('any other failure is thrown (the caller answers 503), never "not for this group"', async () => {
    await expect(credentialIsForGroup(groupless, GROUP, async () => { throw Object.assign(new Error('down'), { status: 500 }) })).rejects.toMatchObject({ status: 503 })
  })
})
