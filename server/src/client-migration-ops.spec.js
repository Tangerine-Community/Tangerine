const { runMigrationOp, JS_PROTOCOL } = require('../../client/src/app/migration/migration-ops')

const GROUP = 'group-abc'
const session = (over = {}) => ({
  verified: true, nativeProtocol: 1, op: 'hello', expectedGroupId: GROUP,
  callerPackage: 'org.tangerinecentral.app', serial: '0001', certSha256: 'ab'.repeat(32), ...over
})
const deps = (over = {}) => ({
  appConfig: { groupId: GROUP, serverUrl: 'https://pro.test/', migrationEnabled: true },
  appVersion: 'v3.50.3',
  getUsers: async () => [{ _id: 'u1', username: 'teacher1', userUUID: 'p1' }, { _id: 'u2', username: 'teacher2', userUUID: 'p2' }],
  getDeviceId: async () => 'dev-1',
  getUploadQueue: async (username) => (username === 'teacher1' ? ['a', 'b'] : ['c']),
  ...over
})

describe('runMigrationOp', () => {
  it('hello answers protocol versions, ops and the group without a login', async () => {
    const r = await runMigrationOp(session(), deps())
    expect(r).toEqual({
      ok: true,
      result: {
        nativeProtocol: 1, jsProtocol: JS_PROTOCOL, appVersion: 'v3.50.3',
        ops: ['hello', 'whoami', 'pendingCount'], groupId: GROUP, serverUrl: 'https://pro.test/'
      }
    })
  })

  it('whoami lists the device id and each account as a hint', async () => {
    const r = await runMigrationOp(session({ op: 'whoami' }), deps())
    expect(r).toEqual({
      ok: true,
      result: { deviceId: 'dev-1', users: [{ username: 'teacher1', userProfileId: 'p1' }, { username: 'teacher2', userProfileId: 'p2' }] }
    })
  })

  it('pendingCount counts unsent records per account and in total', async () => {
    const r = await runMigrationOp(session({ op: 'pendingCount' }), deps())
    expect(r).toEqual({ ok: true, result: { total: 3, users: [{ username: 'teacher1', pending: 2 }, { username: 'teacher2', pending: 1 }] } })
  })

  it('refuses every op while the kill switch is off', async () => {
    const r = await runMigrationOp(session(), deps({ appConfig: { groupId: GROUP } }))
    expect(r).toEqual({ ok: false, error: 'migration disabled' })
  })

  it('refuses a call for another group', async () => {
    const r = await runMigrationOp(session({ expectedGroupId: 'group-other' }), deps())
    expect(r).toEqual({ ok: false, error: 'wrong group' })
  })

  it('refuses a call that names no group', async () => {
    const r = await runMigrationOp(session({ expectedGroupId: null }), deps())
    expect(r).toEqual({ ok: false, error: 'wrong group' })
  })

  it('refuses a denied slip serial or signer', async () => {
    const cfg = { groupId: GROUP, migrationEnabled: true, migrationDenySerials: ['0001'] }
    expect(await runMigrationOp(session(), deps({ appConfig: cfg }))).toEqual({ ok: false, error: 'caller denied' })
    const cfg2 = { groupId: GROUP, migrationEnabled: true, migrationDenyCerts: ['ab'.repeat(32)] }
    expect(await runMigrationOp(session(), deps({ appConfig: cfg2 }))).toEqual({ ok: false, error: 'caller denied' })
  })

  it('refuses an unverified session and an unknown op', async () => {
    expect(await runMigrationOp(session({ verified: false }), deps())).toEqual({ ok: false, error: 'not verified' })
    expect(await runMigrationOp(session({ op: 'exportAll' }), deps())).toEqual({ ok: false, error: 'unsupported op' })
  })

  it('turns a failing op into an error result, never a throw', async () => {
    const r = await runMigrationOp(session({ op: 'pendingCount' }), deps({ getUsers: async () => { throw new Error('db') } }))
    expect(r).toEqual({ ok: false, error: 'op failed' })
  })
})
