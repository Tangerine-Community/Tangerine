/**
 * Blocking a user and letting her back in: all three doors, both directions, every state each can be found in.
 * The credential stores are mocked; `writeUserToken` and `put` are spies, since the CALL is what is asserted.
 */

jest.mock('./routes/device-credential-issue', () => ({
  readUserToken: jest.fn(),
  writeUserToken: jest.fn(async () => {}),
  readUserTrust: jest.fn(),
  writeUserTrust: jest.fn(async () => {})
}))
jest.mock('./routes/group-accounts', () => ({
  readAccountsByProfile: jest.fn(),
  accountsDb: jest.fn(),
  ensureAccountsDb: jest.fn(async () => {})
}))

const { readUserToken, writeUserToken, readUserTrust, writeUserTrust } = require('./routes/device-credential-issue')
const { readAccountsByProfile, accountsDb, ensureAccountsDb } = require('./routes/group-accounts')
const { setTeacherBlocked } = require('./user-block')

const put = jest.fn(async () => ({ ok: true }))

const block = (ids, options) => setTeacherBlocked('g1', ids, true, options)
const unblock = (ids, options) => setTeacherBlocked('g1', ids, false, options)

const liveCode = () => readUserToken.mockResolvedValue({ token: 'ABC12345', active: true, reusable: false, revoked: false })
const revokedCode = () => readUserToken.mockResolvedValue({ token: 'ABC12345', active: false, reusable: false, revoked: true })
const account = over => Object.assign({ _id: 'account:amina', passwordHash: 'bcrypt-hash', active: true }, over)

beforeEach(() => {
  jest.clearAllMocks()
  accountsDb.mockReturnValue({ put })
  readUserToken.mockResolvedValue(null)
  readAccountsByProfile.mockResolvedValue([])
  readUserTrust.mockResolvedValue('trusted')
  // Re-set, not just cleared. `jest.clearAllMocks()` clears the RECORDED CALLS and leaves the
  // implementation standing, so a `mockRejectedValue` in one door-one test would otherwise make every
  // later test in the file run against a failing write.
  writeUserTrust.mockResolvedValue(undefined)
  writeUserToken.mockResolvedValue(undefined)
  put.mockResolvedValue({ ok: true })
})

describe('blocking — every door', () => {
  it('closes ALL THREE when all three are open, the block first and then the code', async () => {
    // The order is the point: block first (the only door with data crossing it), then the code, then the login
    // (a live code onboards a fresh device without a password).
    const calls = []
    liveCode()
    writeUserTrust.mockImplementation(async () => { calls.push('block') })
    writeUserToken.mockImplementation(async () => { calls.push('code') })
    readAccountsByProfile.mockResolvedValue([account()])
    put.mockImplementation(async () => { calls.push('login'); return { ok: true } })

    const result = await block(['t1'])

    expect(calls).toEqual(['block', 'code', 'login'])
    expect(result).toMatchObject({ blocked: true, checked: 1, trustChanged: 1, codesRevoked: 1, loginsChanged: 1 })
    expect(result.teachers[0]).toMatchObject({
      userProfileId: 't1', trust: 'blocked', code: 'revoked', login: 'disabled'
    })
  })

  it('blocks a teacher who has no code and no login at all', async () => {
    // The commonest case in a self-registration group, and it must still shut the door she DOES have.
    const result = await block(['t1'])
    expect(writeUserTrust).toHaveBeenCalledWith('g1', 't1', 'blocked')
    expect(result.teachers[0]).toMatchObject({ trust: 'blocked', code: 'none', login: 'none' })
  })

  it('blocks a teacher with NO trust document rather than leaving her alone', async () => {
    // She has reached no group data, so nothing is crossing the door today -- but `writeUserTrust` upserts,
    // and a trust document arriving later must not find the door open behind it.
    readUserTrust.mockResolvedValue(null)
    const result = await block(['t1'])
    expect(writeUserTrust).toHaveBeenCalledWith('g1', 't1', 'blocked')
    expect(result.teachers[0].trust).toBe('blocked')
  })

  it('reports an already-blocked user without writing again', async () => {
    readUserTrust.mockResolvedValue('blocked')
    const result = await block(['t1'])
    expect(writeUserTrust).not.toHaveBeenCalled()
    expect(result).toMatchObject({ trustChanged: 0 })
    expect(result.teachers[0].trust).toBe('already_blocked')
  })

  it('does NOT revoke a code that was never minted', async () => {
    // `revoked` means "an admin killed a real code". Writing the flag onto somebody who never had one
    // reports a code that never existed as taken away, and destroys the `none` vs `used` distinction the
    // re-issue flow depends on.
    readUserToken.mockResolvedValue(null)
    const result = await block(['t1'])
    expect(writeUserToken).not.toHaveBeenCalled()
    expect(result.teachers[0].code).toBe('none')
  })

  it('leaves an already-revoked and an already-spent code as they are', async () => {
    revokedCode()
    expect((await block(['t1'])).teachers[0].code).toBe('already_revoked')

    jest.clearAllMocks()
    accountsDb.mockReturnValue({ put })
    readUserTrust.mockResolvedValue('trusted')
    readAccountsByProfile.mockResolvedValue([])
    readUserToken.mockResolvedValue({ token: 'A', active: false, revoked: false })
    expect((await block(['t1'])).teachers[0].code).toBe('already_used')
    expect(writeUserToken).not.toHaveBeenCalled()
  })

  it('does not count a password-less marker document as a login', async () => {
    // An opt-out row is not a login, so it is reported `none` rather than counted as one taken away.
    readAccountsByProfile.mockResolvedValue([{ _id: 'account:x', optedOut: true, active: true }])
    const result = await block(['t1'])
    expect(put).not.toHaveBeenCalled()
    expect(result.teachers[0].login).toBe('none')
  })

  it('reports an already-disabled login without rewriting it', async () => {
    readAccountsByProfile.mockResolvedValue([account({ active: false })])
    const result = await block(['t1'])
    expect(put).not.toHaveBeenCalled()
    expect(result.teachers[0].login).toBe('already_disabled')
  })

  it('KEEPS the password hash when it disables a login', async () => {
    readAccountsByProfile.mockResolvedValue([account()])
    await block(['t1'])
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ passwordHash: 'bcrypt-hash', active: false }))
  })
})

describe('unblocking — the mirror, and not the exact inverse', () => {
  const blockedAndShut = () => {
    readUserTrust.mockResolvedValue('blocked')
    readAccountsByProfile.mockResolvedValue([account({ active: false })])
    revokedCode()
  }

  // ADMIT CASE FIRST. Every refusal test below passes against a function that does nothing at all.
  it('lifts the block and re-enables the login', async () => {
    blockedAndShut()
    const result = await unblock(['t1'], { trustState: 'unconfirmed' })
    expect(writeUserTrust).toHaveBeenCalledWith('g1', 't1', 'unconfirmed')
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ _id: 'account:amina', active: true }))
    expect(result).toMatchObject({ blocked: false, checked: 1, trustChanged: 1, loginsChanged: 1 })
    expect(result.teachers[0]).toMatchObject({ trust: 'unconfirmed', login: 'enabled', code: 'left_revoked' })
  })

  // SHE SIGNS IN WITH THE PASSWORD SHE HAD. Re-enabling is a flag, not a re-issue.
  it('keeps the password hash exactly as it was', async () => {
    blockedAndShut()
    await unblock(['t1'])
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ passwordHash: 'bcrypt-hash' }))
    expect(put).not.toHaveBeenCalledWith(expect.objectContaining({ mustChangePassword: true }))
  })

  // THE GROUP'S OWN SETTING, so a returning teacher is treated exactly like a newly imported one --
  // never more generously, and never less.
  it('restores trust to the state the caller names', async () => {
    blockedAndShut()
    await unblock(['t1'], { trustState: 'trusted' })
    expect(writeUserTrust).toHaveBeenCalledWith('g1', 't1', 'trusted')
  })

  it('falls back to `unconfirmed` when the caller names nothing', async () => {
    // The default exists so a caller that forgets cannot accidentally grant trust.
    blockedAndShut()
    await unblock(['t1'])
    expect(writeUserTrust).toHaveBeenCalledWith('g1', 't1', 'unconfirmed')
  })

  it('REFUSES to "unblock" to blocked', async () => {
    // A programmer error, and it throws rather than reporting: `writeUserTrust` ignores a state it does
    // not recognise, so a silent no-op would leave her blocked and report success.
    await expect(unblock(['t1'], { trustState: 'blocked' })).rejects.toThrow(/cannot restore trust to/)
  })

  it('does NOT resurrect the revoked code, and says so', async () => {
    blockedAndShut()
    const result = await unblock(['t1'])
    expect(writeUserToken).not.toHaveBeenCalled()
    expect(result.teachers[0].code).toBe('left_revoked')
    expect(result.note).toMatch(/NOT restored/)
  })

  it('says nothing about a code for somebody who never had one', async () => {
    // A note that is always on is read as decoration and then not read at all.
    readUserTrust.mockResolvedValue('blocked')
    readUserToken.mockResolvedValue(null)
    const result = await unblock(['t1'])
    expect(result.teachers[0].code).toBe('none')
    expect(result.note).toBeUndefined()
  })

  // ONLY FROM `blocked`. A user an administrator has since locked, or one left unconfirmed, is in a
  // state this act did not put her in and has no business overwriting.
  it.each([['locked'], ['unconfirmed'], ['trusted']])('leaves a %s user exactly as she is', async (state) => {
    readUserTrust.mockResolvedValue(state)
    readAccountsByProfile.mockResolvedValue([account({ active: false })])
    const result = await unblock(['t1'], { trustState: 'trusted' })
    expect(writeUserTrust).not.toHaveBeenCalled()
    expect(result.teachers[0].trust).toBe('not_blocked')
    expect(result.trustChanged).toBe(0)
  })

  it('leaves a user with no trust record at all alone', async () => {
    readUserTrust.mockResolvedValue(null)
    const result = await unblock(['t1'])
    expect(writeUserTrust).not.toHaveBeenCalled()
    expect(result.teachers[0].trust).toBe('not_blocked')
  })

  it('reports a login that was never disabled as already_enabled', async () => {
    readUserTrust.mockResolvedValue('blocked')
    readAccountsByProfile.mockResolvedValue([account({ active: true })])
    const result = await unblock(['t1'])
    expect(put).not.toHaveBeenCalled()
    expect(result.teachers[0]).toMatchObject({ trust: 'unconfirmed', login: 'already_enabled' })
  })

  it('reports `none` for somebody with no login to re-enable', async () => {
    readUserTrust.mockResolvedValue('blocked')
    readAccountsByProfile.mockResolvedValue([])
    const result = await unblock(['t1'])
    expect(result.teachers[0]).toMatchObject({ trust: 'unconfirmed', login: 'none' })
  })

  it('re-enables the login of a user who was NOT blocked, when the roster says she is active', async () => {
    // The two doors are independent: an account disabled by an earlier departure must come back even if
    // an administrator already lifted her trust by hand. Refusing would leave the roster saying she is
    // back and the login screen saying she is not.
    readUserTrust.mockResolvedValue('unconfirmed')
    readAccountsByProfile.mockResolvedValue([account({ active: false })])
    const result = await unblock(['t1'])
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ active: true }))
    expect(result.teachers[0]).toMatchObject({ trust: 'not_blocked', login: 'enabled' })
  })
})

describe('round trips', () => {
  it('block then unblock leaves her unconfirmed with her login back and her code dead', async () => {
    liveCode()
    readAccountsByProfile.mockResolvedValue([account()])
    const blocking = await block(['t1'])
    expect(blocking.teachers[0]).toMatchObject({ trust: 'blocked', code: 'revoked', login: 'disabled' })

    readUserTrust.mockResolvedValue('blocked')
    revokedCode()
    readAccountsByProfile.mockResolvedValue([account({ active: false })])
    const unblocking = await unblock(['t1'])
    expect(unblocking.teachers[0]).toMatchObject({ trust: 'unconfirmed', code: 'left_revoked', login: 'enabled' })
  })

  it('is idempotent in both directions', async () => {
    readUserTrust.mockResolvedValue('blocked')
    revokedCode()
    readAccountsByProfile.mockResolvedValue([account({ active: false })])
    const again = await block(['t1'])
    expect(again).toMatchObject({ trustChanged: 0, codesRevoked: 0, loginsChanged: 0 })

    readUserTrust.mockResolvedValue('unconfirmed')
    readAccountsByProfile.mockResolvedValue([account({ active: true })])
    const back = await unblock(['t1'])
    expect(back).toMatchObject({ trustChanged: 0, loginsChanged: 0 })
  })
})

describe('best effort, per teacher', () => {
  // These run after an import has already committed, so throwing would abort the remaining teachers and
  // leave the roster saying "archived" for people whose doors are still open -- the worst of both.
  it('carries on past a teacher whose block throws, and records it against her', async () => {
    writeUserTrust.mockImplementation(async (g, id) => {
      if (id === 't1') throw new Error('devices db unreachable')
    })
    const result = await block(['t1', 't2'])
    expect(result.teachers[0]).toMatchObject({ trust: 'failed', trustError: 'devices db unreachable' })
    expect(result.teachers[1]).toMatchObject({ trust: 'blocked' })
    expect(result.trustChanged).toBe(1)
  })

  it('a failed door does not stop the other two for the same teacher', async () => {
    liveCode()
    readAccountsByProfile.mockResolvedValue([account()])
    writeUserTrust.mockRejectedValue(new Error('devices db unreachable'))
    const result = await block(['t1'])
    expect(result.teachers[0]).toMatchObject({ trust: 'failed', code: 'revoked', login: 'disabled' })
  })

  it('records a failing account store against the login, not the whole run', async () => {
    readAccountsByProfile.mockRejectedValue(new Error('accounts db down'))
    const result = await block(['t1'])
    expect(result.teachers[0]).toMatchObject({ trust: 'blocked', login: 'failed', loginError: 'accounts db down' })
  })

  it('writes nothing on a dry run, and still reports what it would do', async () => {
    liveCode()
    readAccountsByProfile.mockResolvedValue([account()])
    const result = await block(['t1'], { dryRun: true })
    expect(writeUserTrust).not.toHaveBeenCalled()
    expect(writeUserToken).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
    expect(result).toMatchObject({ trustChanged: 1, codesRevoked: 1, loginsChanged: 1 })
  })

  it('de-duplicates and ignores empty ids', async () => {
    liveCode()
    const result = await block(['t1', 't1', '', null])
    expect(result.checked).toBe(1)
    expect(writeUserToken).toHaveBeenCalledTimes(1)
  })

  it('an empty list does nothing at all', async () => {
    const result = await block([])
    expect(result).toMatchObject({ checked: 0, trustChanged: 0, codesRevoked: 0, loginsChanged: 0 })
    expect(ensureAccountsDb).not.toHaveBeenCalled()
    expect(writeUserTrust).not.toHaveBeenCalled()
    expect(result.note).toBeUndefined()
  })

  it('tells the operator a revoked code will not come back on re-activation', async () => {
    liveCode()
    const result = await block(['t1'])
    expect(result.note).toMatch(/does NOT restore a revoked/i)
  })

  it('says nothing about re-activation when no code was revoked', async () => {
    const result = await block(['t1'])
    expect(result.note).toBeUndefined()
  })
})


/**
 * A profile can carry more than one account document (roster name, later claim or rename), so block and
 * unblock must move every row, in both directions. Not fixed here: a login with no server row at all
 * (device sign-in is local; only the 423 at the next sync forces it dark).
 */
describe('finding 72 — every account row bound to the profile, not the first one found', () => {
  const rowA = over => Object.assign({ _id: 'account:sharifa.t2', passwordHash: 'h', active: true }, over)
  const rowB = over => Object.assign({ _id: 'account:sharifa.t2d', passwordHash: 'h', active: true }, over)

  it('REGRESSION: blocking disables EVERY row, not just the first', async () => {
    readAccountsByProfile.mockResolvedValue([rowA(), rowB()])
    const result = await block(['t1'])
    const written = put.mock.calls.map(c => c[0])
    expect(written.map(d => d._id).sort()).toEqual(['account:sharifa.t2', 'account:sharifa.t2d'])
    expect(written.every(d => d.active === false)).toBe(true)
    expect(result.teachers[0].login).toBe('disabled')
    // Reported so an operator can see there was more than one door of this kind.
    expect(result.teachers[0].logins).toBe(2)
  })

  it('REGRESSION: unblocking re-enables EVERY row, so the round trip is symmetric', async () => {
    readAccountsByProfile.mockResolvedValue([rowA({ active: false }), rowB({ active: false })])
    readUserTrust.mockResolvedValue('blocked')
    const result = await unblock(['t1'], { trustState: 'trusted' })
    const written = put.mock.calls.map(c => c[0])
    expect(written.map(d => d._id).sort()).toEqual(['account:sharifa.t2', 'account:sharifa.t2d'])
    expect(written.every(d => d.active === true)).toBe(true)
    expect(result.teachers[0].login).toBe('enabled')
  })

  it('a row already in the target state is not rewritten, and the run still reports the change', async () => {
    // The mixed case is the one the single read could never see: one row already disabled, one live.
    // Reporting `already_disabled` here would say the block did nothing when it closed a live door.
    readAccountsByProfile.mockResolvedValue([rowA({ active: false }), rowB()])
    const result = await block(['t1'])
    const written = put.mock.calls.map(c => c[0])
    expect(written.map(d => d._id)).toEqual(['account:sharifa.t2d'])
    expect(result.teachers[0].login).toBe('disabled')
    expect(result.loginsChanged).toBe(1)
  })

  it('ADMIT CASE: the password hash on every row survives the round trip', async () => {
    // A block that quietly destroyed the credential would pass every assertion above. She signs back in
    // with the password she had.
    readAccountsByProfile.mockResolvedValue([rowA(), rowB()])
    await block(['t1'])
    expect(put.mock.calls.map(c => c[0]).every(d => d.passwordHash === 'h')).toBe(true)
  })

  it('a password-less marker among real rows is still not counted as a login', async () => {
    readAccountsByProfile.mockResolvedValue([{ _id: 'account:x', optedOut: true, active: true }, rowB()])
    const result = await block(['t1'])
    expect(put.mock.calls.map(c => c[0]._id)).toEqual(['account:sharifa.t2d'])
    expect(result.teachers[0].logins).toBe(1)
  })

  it('no rows at all is reported as `none` — there is nothing here to disable', async () => {
    // Her real case. The report must not claim a login was taken away when none exists on the server;
    // see the header for what does close that door.
    readAccountsByProfile.mockResolvedValue([])
    const result = await block(['t1'])
    expect(result.teachers[0].login).toBe('none')
    expect(result.loginsChanged).toBe(0)
    expect(put).not.toHaveBeenCalled()
  })
})
