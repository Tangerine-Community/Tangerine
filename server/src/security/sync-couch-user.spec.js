/**
 * The per-user CouchDB account the proxy authenticates upstream with: per-user, not admin, so
 * `_design/roster-guard` can read the `createdBy-<profileId>` role (admin would give it no identity).
 */
const { syncCouchUserName, isProxyCouchUser, ensureSyncCouchUser } = require('./sync-couch-user.js')
const { SESSION_USER_PREFIXES, isExpiredSessionUser } = require('./session-expiry.js')

const ME = 'user-profile-0009e77a-9953-44fd-b41a-9ff3caa833e6'
const G = 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847'

describe('syncCouchUserName', () => {
  it('is stable for a user, so the account is created once and reused', () => {
    // Unlike `syncUser-<uuid>-<ts>`, this account is never handed to a device, so there is nothing
    // to expire and no reason to mint a new one per sync — which is what produced 1194 live
    // credentials on the live rig.
    expect(syncCouchUserName(G, ME)).toBe(syncCouchUserName(G, ME))
    expect(syncCouchUserName(G, ME)).not.toBe(syncCouchUserName(G, 'user-profile-other'))
  })

  it('carries the group, so one profile id in two groups gets two accounts', () => {
    // A profile id copied into a second group (a duplicated group) shared ONE `_users` account: the
    // second group's mint overwrote the password and roles the first group's trust doc still held,
    // and the first group's syncs 401'd with "Name or password is incorrect".
    expect(syncCouchUserName(G, ME)).toBe(`apiSyncUser-${G}-${ME}`)
    expect(syncCouchUserName(G, ME)).not.toBe(syncCouchUserName('group-other', ME))
  })

  it('refuses a group id that is not a plain identifier', () => {
    expect(() => syncCouchUserName('../_users', ME)).toThrow()
    expect(() => syncCouchUserName('', ME)).toThrow()
  })

  it('is NOT swept by the session expiry sweeper', () => {
    // The sweeper deletes anything starting with `syncUser-`/`adminUser-`, and EXPIRES a name it
    // cannot date. A prefix collision here would delete the proxy's account every hour and break
    // sync for every device on the /api path.
    const name = syncCouchUserName(G, ME)
    expect(SESSION_USER_PREFIXES.some(p => name.startsWith(p))).toBe(false)
    expect(isExpiredSessionUser(`org.couchdb.user:${name}`, name, Date.now(), 1)).toBe(false)
  })

  it('produces a name CouchDB accepts — no separators, no spaces', () => {
    expect(syncCouchUserName(G, ME)).toMatch(/^[A-Za-z0-9_.-]+$/)
  })

  it('refuses a profile id that is not a plain identifier', () => {
    // The name reaches a `_users` document id; a value with a slash or a colon in it would land
    // somewhere else entirely.
    expect(() => syncCouchUserName('../org.couchdb.user:admin')).toThrow()
    expect(() => syncCouchUserName('')).toThrow()
    expect(() => syncCouchUserName(null)).toThrow()
  })

  it('recognises its own accounts, so an audit can tell them apart', () => {
    expect(isProxyCouchUser(syncCouchUserName(G, ME))).toBe(true)
    expect(isProxyCouchUser('syncUser-abc-123')).toBe(false)
    expect(isProxyCouchUser('adminUser-abc-123')).toBe(false)
    expect(isProxyCouchUser('a-real-person')).toBe(false)
  })
})

describe('ensureSyncCouchUser persists the credential it created', () => {
  /**
   * The password is remembered only on the `user-trust:<id>` doc; without one (a not-yet-migrated user) the
   * credential must still be persisted, or every cold cache rotates the `_users` password and breaks other processes.
   */
  const args = (over = {}) => Object.assign({
    groupId: 'group-x',
    userProfileId: 'user-1',
    getTrustDoc: async () => null,
    putTrustDoc: async () => {},
    putCouchUser: async () => {}
  }, over)

  it('creates the trust document when there is none, so the password survives', async () => {
    const written = []
    await ensureSyncCouchUser(args({ putTrustDoc: async (doc) => { written.push(doc) } }))
    expect(written).toHaveLength(1)
    expect(written[0]._id).toBe('user-trust:user-1')
    expect(written[0].apiSyncCredential.name).toBe('apiSyncUser-group-x-user-1')
    expect(written[0].apiSyncCredential.password).toBeTruthy()
  })

  it('a trust document it creates is shaped like every other: type and owner, and no trust state', async () => {
    const written = []
    await ensureSyncCouchUser(args({ putTrustDoc: async (doc) => { written.push(doc) } }))
    expect(written[0]).toMatchObject({ _id: 'user-trust:user-1', type: 'user-trust', userProfileId: 'user-1' })
    expect(written[0].syncTrustState).toBeUndefined()
  })

  it('reuses the stored password instead of rotating it', async () => {
    let stored = null
    const opts = args({
      getTrustDoc: async () => stored,
      putTrustDoc: async (doc) => { stored = doc },
      putCouchUser: async () => { couchWrites++ }
    })
    let couchWrites = 0
    const first = await ensureSyncCouchUser(opts)
    const second = await ensureSyncCouchUser(opts)
    expect(second.password).toBe(first.password)
    expect(couchWrites).toBe(1)
  })

  it('does not lose the rest of an existing trust document', async () => {
    let stored = null
    await ensureSyncCouchUser(args({
      getTrustDoc: async () => ({ _id: 'user-trust:user-1', _rev: '3-abc', syncTrustState: 'trusted', drained: true }),
      putTrustDoc: async (doc) => { stored = doc }
    }))
    expect(stored.syncTrustState).toBe('trusted')
    expect(stored.drained).toBe(true)
    expect(stored._rev).toBe('3-abc')
  })

  it('regenerates when the stored credential is for a different account name', async () => {
    // A profile id reused, or a doc copied between groups — the name must match or the password is
    // for somebody else's account.
    const first = await ensureSyncCouchUser(args({
      getTrustDoc: async () => ({ _id: 'user-trust:user-1', apiSyncCredential: { name: 'apiSyncUser-someone-else', password: 'p' } })
    }))
    expect(first.name).toBe('apiSyncUser-group-x-user-1')
    expect(first.password).not.toBe('p')
  })

  it('replaces a credential stored under the old group-less name with one under the group name', async () => {
    // Migration: trust docs written before the group was in the name hold `apiSyncUser-<profileId>`.
    let stored = null
    const result = await ensureSyncCouchUser(args({
      getTrustDoc: async () => ({ _id: 'user-trust:user-1', apiSyncCredential: { name: 'apiSyncUser-user-1', password: 'old' } }),
      putTrustDoc: async (doc) => { stored = doc }
    }))
    expect(result.name).toBe('apiSyncUser-group-x-user-1')
    expect(result.password).not.toBe('old')
    expect(stored.apiSyncCredential.name).toBe('apiSyncUser-group-x-user-1')
  })

  it('regenerates when the stored credential has no password', async () => {
    const result = await ensureSyncCouchUser(args({
      getTrustDoc: async () => ({ _id: 'user-trust:user-1', apiSyncCredential: { name: 'apiSyncUser-group-x-user-1' } })
    }))
    expect(result.password).toBeTruthy()
  })

  it('throws when the trust document cannot be saved, rather than handing out an unpersisted password', async () => {
    // The `_users` password was just rotated. Returning it anyway looked like success while the
    // store kept no record of it; the save failing is an error the route answers with 503.
    await expect(ensureSyncCouchUser(args({ putTrustDoc: async () => { throw Object.assign(new Error('down'), { status: 500 }) } })))
      .rejects.toThrow('down')
  })

  it('on a 409, adopts the credential another process saved and puts it back on _users', async () => {
    // Two cold caches rotate at once: A writes _users(pA), B writes _users(pB) and saves trust(pB),
    // A's trust save conflicts. Swallowing that left _users = pA but trust = pB -- every later read
    // returned pB and replication 401'd for good. The loser must make _users match the winner.
    const couch = []
    let reads = 0
    const result = await ensureSyncCouchUser(args({
      getTrustDoc: async () => (reads++ === 0
        ? null
        : { _id: 'user-trust:user-1', _rev: '1-b', apiSyncCredential: { name: 'apiSyncUser-group-x-user-1', password: 'pB' } }),
      putTrustDoc: async () => { throw Object.assign(new Error('Document update conflict'), { status: 409 }) },
      putCouchUser: async (doc) => { couch.push(doc.password) }
    }))
    expect(result).toEqual({ name: 'apiSyncUser-group-x-user-1', password: 'pB' })
    expect(couch[couch.length - 1]).toBe('pB')
  })

  it('on a 409 with no credential stored by the winner, throws', async () => {
    await expect(ensureSyncCouchUser(args({
      getTrustDoc: async () => null,
      putTrustDoc: async () => { throw Object.assign(new Error('conflict'), { status: 409 }) }
    }))).rejects.toThrow('conflict')
  })

  it('does not swallow a failure to create the CouchDB account', async () => {
    // That one is not best-effort: without the account the proxy cannot authenticate upstream at all,
    // and a silent success would send every replication into an unexplained 401.
    await expect(ensureSyncCouchUser(args({ putCouchUser: async () => { throw new Error('couch down') } })))
      .rejects.toThrow('couch down')
  })
})
