/**
 * Block on the Devices screen must mean what a roster `tobedeleted` means: the route calls the same
 * `user-block.js` the roster import calls, then asks the injected reconciler to recompute delivery.
 * Stores are faked at the PouchDB boundary; the request path is real (supertest, the route's own gate).
 */
jest.mock('../create-group-database.js', () => ({
  createServerOnlyGroupDatabase: async () => ({ ok: true }),
  createGroupDatabase: async () => ({ ok: true })
}))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

/** dbName -> Map(docId -> doc). Keyed by DATABASE, so a write to the wrong group is detectable. */
const stores = {}
const docsOf = (name) => (stores[name] = stores[name] || new Map())

jest.mock('pouchdb', () => {
  return function PouchDB (url) {
    const name = String(url).split('/').filter(Boolean).pop()
    const docs = docsOf(name)
    return {
      dbName: name,
      get: async (id) => {
        if (!docs.has(id)) { throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' }) }
        return JSON.parse(JSON.stringify(docs.get(id)))
      },
      put: async (doc) => { docs.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true, id: doc._id, rev: '2-b' } },
      post: async (doc) => {
        const id = doc._id || `doc-${docs.size + 1}`
        docs.set(id, { ...doc, _id: id })
        return { ok: true, id, rev: '1-a' }
      },
      remove: async (doc) => { docs.delete(doc._id); return { ok: true } },
      allDocs: async () => {
        // A store holding `__throw__` stands in for a devices database that is unreachable.
        if (docs.has('__throw__')) { throw new Error('devices database unreachable') }
        // `__missing__` stands in for a devices database that was never created (no device ever registered).
        if (docs.has('__missing__')) { throw Object.assign(new Error('Database does not exist.'), { status: 404, name: 'not_found' }) }
        return { rows: [...docs.values()].map(doc => ({ id: doc._id, doc })) }
      },
      query: async () => ({ rows: [] })
    }
  }
})

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')
const { registerReconciler } = require('../reconcile-on-sync')

const GROUP = 'group-sunrise'
const USER = 'user-profile-amina'
const DEVICES_DB = `${GROUP}-devices`
const ACCOUNTS_DB = `${GROUP}-accounts`
const TRUST_DOC = `user-trust:${USER}`
const ACCOUNT_DOC = 'account:amina'

const improvedDeviceRoutes = require('./improved-devices.js')

const app = express()
app.use(cookieParser())
app.use(express.json())
// Verbatim from express-app.js, same gate.
app.post('/app/:groupId/user/:userProfileId/trust', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.setUserTrust)

const token = createLoginJWT({
  username: 'admin',
  permissions: {
    sitewidePermissions: [],
    // `groupName`, not `groupId` -- `permitOnGroupIf` reads the name.
    groupPermissions: [{ groupName: GROUP, permissions: ['can_access_security'] }]
  }
})
const setTrust = (trustState) => request(app)
  .post(`/app/${GROUP}/user/${USER}/trust`)
  .set('Authorization', token)
  .send({ trustState })

const trustDoc = () => docsOf(DEVICES_DB).get(TRUST_DOC)
const accountDoc = () => docsOf(ACCOUNTS_DB).get(ACCOUNT_DOC)

/** A teacher with all three doors OPEN: trusted, a live code, a working login. */
function seedOpen () {
  docsOf(DEVICES_DB).set(TRUST_DOC, {
    _id: TRUST_DOC,
    type: 'user-trust',
    userProfileId: USER,
    syncTrustState: 'trusted',
    registrationToken: 'ABC12345',
    registrationTokenActive: true,
    registrationTokenRevoked: false
  })
  docsOf(ACCOUNTS_DB).set(ACCOUNT_DOC, {
    _id: ACCOUNT_DOC,
    type: 'tablet-account',
    username: 'amina',
    userProfileId: USER,
    role: 'tablet-user',
    passwordHash: 'bcrypt-hash-of-her-password',
    active: true
  })
}

let reconciled
beforeEach(() => {
  for (const name of Object.keys(stores)) delete stores[name]
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:secret@couchdb:5984/'
  reconciled = []
  // The roster module injects the orchestrator into core; here a spy stands in for it, which is also
  // how a group with no roster data behaves differently from one with it.
  registerReconciler(async (groupId) => { reconciled.push(groupId); return { ok: true } })
})
afterAll(() => registerReconciler(null))

describe('blocking from the Devices screen closes all three doors', () => {
  it('writes the trust, revokes the code and disables the login', async () => {
    seedOpen()
    const res = await setTrust('blocked')

    expect(res.status).toBe(200)
    expect(trustDoc().syncTrustState).toBe('blocked')
    expect(trustDoc().registrationTokenRevoked).toBe(true)
    expect(trustDoc().registrationTokenActive).toBe(false)
    expect(accountDoc().active).toBe(false)
    expect(res.body.doors.teachers[0]).toMatchObject({ trust: 'blocked', code: 'revoked', login: 'disabled' })
  })

  it('keeps her password hash — blocking is not a credential reset', async () => {
    seedOpen()
    await setTrust('blocked')
    expect(accountDoc().passwordHash).toBe('bcrypt-hash-of-her-password')
  })

  it('recomputes delivery, so the block reaches the documents and not just the flag', async () => {
    // Without this the button moved a flag and changed no `accessUserIds` array in the group -- she was
    // stopped only by the sync middleware refusing each request.
    seedOpen()
    const res = await setTrust('blocked')
    expect(reconciled).toEqual([GROUP])
    expect(res.body.accessReconcile).toBe('requested')
  })

  it('writes nothing into another group', async () => {
    seedOpen()
    await setTrust('blocked')
    expect(docsOf(`${'group-harbour'}-devices`).size).toBe(0)
    expect(docsOf(`${'group-harbour'}-accounts`).size).toBe(0)
  })
})

describe('unblocking from the Devices screen', () => {
  const seedBlocked = () => {
    seedOpen()
    const trust = docsOf(DEVICES_DB).get(TRUST_DOC)
    Object.assign(trust, { syncTrustState: 'blocked', registrationTokenActive: false, registrationTokenRevoked: true })
    docsOf(ACCOUNTS_DB).get(ACCOUNT_DOC).active = false
  }

  it('lifts the block and re-enables the login', async () => {
    seedBlocked()
    const res = await setTrust('unconfirmed')
    expect(trustDoc().syncTrustState).toBe('unconfirmed')
    expect(accountDoc().active).toBe(true)
    expect(res.body.doors.teachers[0]).toMatchObject({ trust: 'unconfirmed', login: 'enabled' })
  })

  // THE ADMIN'S OWN CHOICE STANDS. The route passes the state they clicked straight through rather
  // than forcing `unconfirmed` -- an administrator confirming a returning teacher on this screen has
  // decided, and second-guessing it would make the button lie about what it does.
  it('unblocks straight to `trusted` when that is what was clicked', async () => {
    seedBlocked()
    await setTrust('trusted')
    expect(trustDoc().syncTrustState).toBe('trusted')
    expect(accountDoc().active).toBe(true)
  })

  it('does NOT bring the revoked code back', async () => {
    seedBlocked()
    const res = await setTrust('unconfirmed')
    expect(trustDoc().registrationTokenRevoked).toBe(true)
    expect(trustDoc().registrationTokenActive).toBe(false)
    expect(res.body.doors.teachers[0].code).toBe('left_revoked')
    expect(res.body.doors.note).toMatch(/NOT restored/)
  })

  it('recomputes delivery, so she is put back into the lists', async () => {
    seedBlocked()
    await setTrust('unconfirmed')
    expect(reconciled).toEqual([GROUP])
  })
})

describe('the transitions that are neither a block nor an unblock', () => {
  // trusted <-> unconfirmed <-> locked move this one flag and no door, and they must NOT touch her code
  // or her login. A `locked` user keeps her data and her credentials by design; only `blocked` wipes.
  it.each([['trusted'], ['unconfirmed'], ['locked']])('sets %s without touching the code or the login', async (state) => {
    seedOpen()
    const res = await setTrust(state)

    expect(trustDoc().syncTrustState).toBe(state)
    expect(trustDoc().registrationTokenActive).toBe(true)
    expect(trustDoc().registrationTokenRevoked).toBe(false)
    expect(accountDoc().active).toBe(true)
    expect(res.body.doors).toBeUndefined()
  })

  // Trust changes delivery (only `trusted` profiles are in `accessUserIds`), so each transition must
  // trigger a recompute or a confirmed teacher opens an empty app.
  it.each([['trusted', 'locked'], ['trusted', 'unconfirmed'], ['unconfirmed', 'trusted'], ['locked', 'trusted']])(
    'runs the reconcile for %s -> %s', async (from, to) => {
      seedOpen()
      docsOf(DEVICES_DB).get(TRUST_DOC).syncTrustState = from
      const res = await setTrust(to)
      expect(reconciled).toEqual([GROUP])
      expect(res.body.accessReconcile).toBe('requested')
    })

  // ADMIT CASE for the skip: a full group recompute for a click that changed nothing is waste.
  it('does not run the reconcile when the state did not change', async () => {
    seedOpen()
    const res = await setTrust('trusted')
    expect(reconciled).toEqual([])
    expect(res.body.accessReconcile).toBe('skipped')
  })
})

describe('the route still behaves like a route', () => {
  it('refuses an unrecognised trust state before writing anything', async () => {
    seedOpen()
    const res = await setTrust('nonsense')
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('invalid_trustState')
    expect(trustDoc().syncTrustState).toBe('trusted')
  })

  it('does not fail the block when the reconcile itself throws', async () => {
    // The trust write has committed by the time the recompute runs, so a 500 here would describe a block
    // that happened as a block that did not. `runNow` swallows and logs its own failure, which is why
    // the response says `requested` rather than claiming the pass succeeded.
    registerReconciler(async () => { throw new Error('couch unreachable') })
    seedOpen()
    const res = await setTrust('blocked')
    expect(res.status).toBe(200)
    expect(trustDoc().syncTrustState).toBe('blocked')
    expect(res.body.accessReconcile).toBe('requested')
  })

  it('is a no-op reconcile for a group that registered no reconciler', async () => {
    registerReconciler(null)
    seedOpen()
    const res = await setTrust('blocked')
    expect(res.status).toBe(200)
    expect(trustDoc().syncTrustState).toBe('blocked')
  })
})

/**
 * The seam between the button and the reconciler: one read answering who may be listed (only `trusted`
 * profiles, the rule both download gates apply). It throws when it cannot read, so the reconcile writes nothing.
 */
describe('readUserTrustSets -- the seam between the trust store and the reconcile', () => {
  const { readUserTrustSets } = require('./device-credential-issue')

  const trust = (id, state, over) => Object.assign({
    _id: `user-trust:${id}`, type: 'user-trust', userProfileId: id, syncTrustState: state
  }, over)
  const sorted = (set) => [...set].sort()

  it('lists the trusted teacher as trusted', async () => {
    docsOf(DEVICES_DB).set('user-trust:t1', trust('t1', 'trusted'))
    const sets = await readUserTrustSets(GROUP)
    expect(sorted(sets.trusted)).toEqual(['t1'])
    expect(sorted(sets.blocked)).toEqual([])
  })

  it('lists the blocked teacher as blocked, and not as trusted', async () => {
    docsOf(DEVICES_DB).set('user-trust:t1', trust('t1', 'blocked'))
    const sets = await readUserTrustSets(GROUP)
    expect(sorted(sets.blocked)).toEqual(['t1'])
    expect(sorted(sets.trusted)).toEqual([])
  })

  // The states that are neither: recorded (so the legacy profile stamp must NOT be consulted for them)
  // but not trusted.
  it.each([['unconfirmed'], ['locked']])('records a %s teacher as stated but neither trusted nor blocked', async (state) => {
    docsOf(DEVICES_DB).set('user-trust:t1', trust('t1', state))
    const sets = await readUserTrustSets(GROUP)
    expect(sorted(sets.trusted)).toEqual([])
    expect(sorted(sets.blocked)).toEqual([])
    expect(sorted(sets.stated)).toEqual(['t1'])
  })

  // The roster importer writes a trust document carrying only a sync scope. It says nothing about trust,
  // and the download gate then falls back to the legacy profile stamp -- so the reader must too.
  it('does not count a trust document with no state as stated', async () => {
    docsOf(DEVICES_DB).set('user-trust:t1', { _id: 'user-trust:t1', userProfileId: 't1', syncScope: [] })
    const sets = await readUserTrustSets(GROUP)
    expect(sorted(sets.stated)).toEqual([])
  })

  it('identifies a trust document by its id prefix, not by a type field', async () => {
    docsOf(DEVICES_DB).set('device:abc', { _id: 'device:abc', type: 'improved-device', syncTrustState: 'trusted' })
    docsOf(DEVICES_DB).set('user-trust:t1', { _id: 'user-trust:t1', syncTrustState: 'trusted' })
    const sets = await readUserTrustSets(GROUP)
    expect(sorted(sets.trusted)).toEqual(['t1'])
  })

  // UPLOAD-ONLY is a sync SCOPE, not a trust state. A trusted teacher set to upload-only is still trusted
  // here; whether she downloads is the pull scope's decision (`resolve-pull-scope.js`), not this list's.
  it('lists an upload-only teacher as trusted -- scope does not change trust', async () => {
    docsOf(DEVICES_DB).set('user-trust:t1', trust('t1', 'trusted', { syncScope: [{ level: 'school', value: 's1', direction: 'up' }], syncCreatedByMe: false }))
    expect(sorted((await readUserTrustSets(GROUP)).trusted)).toEqual(['t1'])
  })

  // A device row mirrors each user's trust for the listing. The mirror is a copy, not the authority:
  // "blocked in the store but trusted on the device row" is blocked.
  it('takes the trust from the store, never from a device row that mirrors it', async () => {
    docsOf(DEVICES_DB).set('improved-device:d1', { _id: 'improved-device:d1', type: 'improved-device', authorizedUsers: [{ userProfileId: 't1', trustState: 'trusted' }] })
    docsOf(DEVICES_DB).set('user-trust:t1', trust('t1', 'blocked'))
    const sets = await readUserTrustSets(GROUP)
    expect(sorted(sets.trusted)).toEqual([])
    expect(sorted(sets.blocked)).toEqual(['t1'])
  })

  it('falls back to the document id when the row carries no userProfileId', async () => {
    docsOf(DEVICES_DB).set('user-trust:t-old', { _id: 'user-trust:t-old', type: 'user-trust', syncTrustState: 'blocked' })
    expect(sorted((await readUserTrustSets(GROUP)).blocked)).toEqual(['t-old'])
  })

  it('reads THIS group\'s devices store and not another group\'s', async () => {
    docsOf('group-elsewhere-devices').set('user-trust:t9', trust('t9', 'trusted'))
    expect(sorted((await readUserTrustSets(GROUP)).trusted)).toEqual([])
  })

  it('throws when the devices database is unreachable, rather than answering an empty list', async () => {
    docsOf(DEVICES_DB).set('__throw__', { _id: '__throw__' })
    docsOf(DEVICES_DB).set('user-trust:t1', trust('t1', 'trusted'))
    await expect(readUserTrustSets(GROUP)).rejects.toThrow(/devices database unreachable/)
  })

  // ADMIT CASE for the throw: a group where no device ever registered has no devices database at all.
  // That is an answer -- nobody is trusted -- not a failure, and throwing would stop the reconcile forever.
  it('answers empty sets when the devices database does not exist', async () => {
    docsOf(DEVICES_DB).set('__missing__', { _id: '__missing__' })
    const sets = await readUserTrustSets(GROUP)
    expect(sorted(sets.trusted)).toEqual([])
    expect(sorted(sets.stated)).toEqual([])
  })
})

/**
 * A trust change changes delivery, so every write of a NEW state asks for a recompute. The one writer is
 * `writeUserTrust`; every door that confirms a teacher (claim, code, account login, the Devices screen,
 * a roster departure) goes through it, so the request lives there rather than at each door.
 */
describe('writeUserTrust asks for a recompute when the state changes', () => {
  const reconcileOnSync = require('../reconcile-on-sync')
  const { writeUserTrust } = require('./device-credential-issue')
  let nudged
  beforeEach(() => { nudged = jest.spyOn(reconcileOnSync, 'onSyncSession').mockImplementation(() => {}) })
  afterEach(() => nudged.mockRestore())

  it('asks when an unconfirmed teacher becomes trusted', async () => {
    docsOf(DEVICES_DB).set(TRUST_DOC, { _id: TRUST_DOC, userProfileId: USER, syncTrustState: 'unconfirmed' })
    await writeUserTrust(GROUP, USER, 'trusted')
    expect(trustDoc().syncTrustState).toBe('trusted')
    expect(nudged).toHaveBeenCalledWith(GROUP)
  })

  it('asks when a first trust is written for a teacher with no record', async () => {
    await writeUserTrust(GROUP, USER, 'trusted')
    expect(nudged).toHaveBeenCalledWith(GROUP)
  })

  it('asks when a trusted teacher is locked', async () => {
    docsOf(DEVICES_DB).set(TRUST_DOC, { _id: TRUST_DOC, userProfileId: USER, syncTrustState: 'trusted' })
    await writeUserTrust(GROUP, USER, 'locked')
    expect(nudged).toHaveBeenCalledWith(GROUP)
  })

  // ADMIT CASE for the skip. A re-issue re-writes `trusted` on every credential refresh; a full group
  // recompute per refresh would be a reconcile storm.
  it('does not ask when the state is unchanged', async () => {
    docsOf(DEVICES_DB).set(TRUST_DOC, { _id: TRUST_DOC, userProfileId: USER, syncTrustState: 'trusted' })
    await writeUserTrust(GROUP, USER, 'trusted')
    expect(nudged).not.toHaveBeenCalled()
  })

  it('does not ask for a state it refuses to write', async () => {
    await writeUserTrust(GROUP, USER, 'nonsense')
    expect(nudged).not.toHaveBeenCalled()
  })
})
