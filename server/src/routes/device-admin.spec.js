/**
 * Device-administration routes: inventory, per-user trust and scope, lock/unlock/drain.
 * Trust lives in server-only `user-trust:<userProfileId>`; an unknown `lockDevice` scope fails closed.
 */

// Stubbed: provisioning _security on the -devices database is a real CouchDB call.
jest.mock('../create-group-database.js', () => ({
  createServerOnlyGroupDatabase: async () => ({ ok: true }),
  createGroupDatabase: async () => ({ ok: true })
}))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

/** dbName -> Map(docId -> doc). Keyed by database so a cross-group write is detectable. */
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
      put: async (doc) => {
        docs.set(doc._id, JSON.parse(JSON.stringify(doc)))
        return { ok: true, id: doc._id, rev: '2-b' }
      },
      post: async (doc) => {
        const id = doc._id || `doc-${docs.size + 1}`
        docs.set(id, { ...doc, _id: id })
        return { ok: true, id, rev: '1-a' }
      },
      remove: async (doc) => { docs.delete(doc._id); return { ok: true } },
      allDocs: async () => ({ rows: [...docs.values()].map(doc => ({ id: doc._id, doc })) }),
      query: async () => ({ rows: [] })
    }
  }
})

// Finding 100 part D: setUserSync rejects any scope entry naming a location not on the group
// location-list. These tests exercise a real, valid scope, so the list must hold the nodes they name.
// Only the disk read is stubbed; the existence check (loc-tree) runs for real.
jest.mock('../modules/roster/services/location-store', () => {
  const actual = jest.requireActual('../modules/roster/services/location-store')
  return {
    ...actual,
    readList: async () => ({
      id: 'location-list', name: 'Location List',
      locationsLevels: ['Region', 'School'],
      locations: { r1: { id: 'r1', label: 'Region One', children: {
        'school-a': { id: 'school-a', label: 'School A', children: {} },
        'school-b': { id: 'school-b', label: 'School B', children: {} },
        'school-x': { id: 'school-x', label: 'School X', children: {} }
      } } }
    })
  }
})

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const DEVICE = 'device-tablet-7'
const USER = 'user-profile-teacher-1'
const DEVICES_DB = `${GROUP}-devices`

const improvedDeviceRoutes = require('./improved-devices.js')
const deviceLockRoutes = require('./device-lock.js')

// A well-formed sync-scope entry (finding 100 B/C): a path of {level, value} nodes that exist on the
// list mocked above. Bare strings were never a valid entry -- the pull path reads `entry.path`.
const scopeEntry = (value, level = 'School') => ({ path: [{ level, value }], direction: 'both' })

const app = express()
app.use(cookieParser())
app.use(express.json())
// Verbatim from express-app.js, same gates, same order.
app.post('/app/:groupId/device/:deviceId/lock', isAuthenticated, permitOnGroupIf('can_access_devices'), deviceLockRoutes.lockDevice)
app.post('/app/:groupId/device/:deviceId/unlock', isAuthenticated, permitOnGroupIf('can_access_devices'), deviceLockRoutes.unlockDevice)
app.get('/app/:groupId/improved-devices', isAuthenticated, permitOnGroupIf('can_access_devices'), improvedDeviceRoutes.list)
app.get('/app/:groupId/user/:userProfileId/trust', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.getUserTrust)
app.post('/app/:groupId/user/:userProfileId/trust', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.setUserTrust)
app.get('/app/:groupId/user/:userProfileId/sync-scope', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.getUserSync)
app.post('/app/:groupId/user/:userProfileId/sync-scope', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.setUserSync)
// The device-facing pair. Mounted here WITHOUT their real gate, deliberately: the gate
// (`hasDeviceOrUploadToken`) has its own suite, and what this file tests is the handler's effect on
// the device document.
app.get('/probe/:groupId/device/:deviceId/lock-state', deviceLockRoutes.getLockState)
app.post('/probe/:groupId/device/:deviceId/lock-drain-complete', deviceLockRoutes.completeDrain)

const tokenFor = (groups) => createLoginJWT({
  username: 'admin',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})

const DEVICE_ADMIN = tokenFor({ [GROUP]: ['can_access_devices'] })
const SECURITY_ADMIN = tokenFor({ [GROUP]: ['can_access_security'] })
const NOBODY = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({ [OTHER]: ['can_access_devices', 'can_access_security'] })

const as = (token, method, url) => {
  const req = request(app)[method](url)
  return token ? req.set('Authorization', token) : req
}

const seedDevice = (extra = {}) => docsOf(DEVICES_DB).set(DEVICE, {
  _id: DEVICE,
  _rev: '1-a',
  type: 'improved-device',
  token: 'device-secret',
  authorizedUsers: [{ userProfileId: USER, trustState: 'unconfirmed' }],
  inventory: { android: '13', app: '3.50.2' },
  ...extra
})

beforeEach(() => {
  Object.keys(stores).forEach(k => delete stores[k])
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:secret@couchdb:5984/'
  delete process.env.T_LOCK_POLICY
  seedDevice()
})

describe('the improved-device inventory listing', () => {

  it('lists the improved devices of this group', async () => {
    const res = await as(DEVICE_ADMIN, 'get', `/app/${GROUP}/improved-devices`)
    expect(res.status).toBe(200)
    expect(res.body.devices || res.body).toBeTruthy()
    expect(JSON.stringify(res.body)).toContain(DEVICE)
  })

  it('shows nothing for a group with no device store, rather than failing', async () => {
    docsOf(DEVICES_DB).clear()
    const res = await as(DEVICE_ADMIN, 'get', `/app/${GROUP}/improved-devices`)
    expect(res.status).toBe(200)
  })

  it('never reports the device token to the client', async () => {
    // The listing is a display surface; the token in that document IS the device credential.
    const res = await as(DEVICE_ADMIN, 'get', `/app/${GROUP}/improved-devices`)
    expect(JSON.stringify(res.body)).not.toContain('device-secret')
  })

  it('leaves out documents that are not improved devices', async () => {
    // `{groupId}-devices` also holds one `user-trust:<id>` per user. Those are server-only security
    // records and have no business in a device listing.
    docsOf(DEVICES_DB).set(`user-trust:${USER}`, { _id: `user-trust:${USER}`, trustState: 'trusted', token: 'PERSONALQR' })
    const res = await as(DEVICE_ADMIN, 'get', `/app/${GROUP}/improved-devices`)
    expect(JSON.stringify(res.body)).not.toContain('PERSONALQR')
  })
})

describe('per-user trust', () => {

  it('defaults to unconfirmed when nothing is on record', async () => {
    const res = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/trust`)
    expect(res.status).toBe(200)
    expect(res.body.trustState).toBe('unconfirmed')
  })

  it('writes trust to the server-only store, not to the user profile', async () => {
    const res = await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'trusted' })
    expect(res.status).toBe(200)
    // The whole point of the store: a client replicating its profile cannot shadow this.
    const stored = docsOf(DEVICES_DB).get(`user-trust:${USER}`)
    expect(stored).toBeTruthy()
    // The store's field is `syncTrustState`; the per-device binding's field is `trustState`. Two names
    // for the same fact, and the store's is the authoritative one -- worth pinning, because reading
    // the wrong one off the wrong document returns undefined rather than failing.
    expect(stored.syncTrustState).toBe('trusted')
    expect(stored.type).toBe('user-trust')
  })

  it('reads back what it wrote', async () => {
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'trusted' })
    const res = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/trust`)
    expect(res.body.trustState).toBe('trusted')
  })

  it('mirrors the new state into every device binding, so the listing is accurate at once', async () => {
    const res = await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'trusted' })
    expect(res.body.devicesUpdated).toBe(1)
    expect(docsOf(DEVICES_DB).get(DEVICE).authorizedUsers[0].trustState).toBe('trusted')
  })

  it('accepts every state the system defines, and nothing else', async () => {
    for (const trustState of ['trusted', 'unconfirmed', 'locked', 'blocked']) {
      const res = await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState })
      expect(res.status).toBe(200)
    }
    for (const bad of ['TRUSTED', 'revoked', '', null, 42, { trustState: 'trusted' }]) {
      const res = await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: bad })
      expect(res.status).toBe(400)
    }
  })

  it('writes nothing when the state is rejected', async () => {
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'nonsense' })
    expect(docsOf(DEVICES_DB).has(`user-trust:${USER}`)).toBe(false)
    expect(docsOf(DEVICES_DB).get(DEVICE).authorizedUsers[0].trustState).toBe('unconfirmed')
  })

  it('blocking is a state, not a deletion -- the record stays readable', async () => {
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'blocked' })
    const res = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/trust`)
    expect(res.body.trustState).toBe('blocked')
  })
})

describe('per-user sync scope', () => {

  it('defaults to an empty scope with own-records ON', async () => {
    const res = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/sync-scope`)
    expect(res.status).toBe(200)
    expect(res.body.syncScope).toEqual([])
    // Own-records defaults ON: a user with no scope must still be able to pull what they collected.
    expect(res.body.syncCreatedByMe).toBe(true)
  })

  it('saves a scope and reads it back', async () => {
    const scope = [scopeEntry('school-a'), scopeEntry('school-b')]
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/sync-scope`)
      .send({ syncScope: scope, syncCreatedByMe: true })
    const res = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/sync-scope`)
    expect(res.body.syncScope).toEqual(scope)
  })

  it('records own-records OFF when an admin turns it off, and does not treat it as absent', async () => {
    // `false` and `undefined` mean different things here, and the read normalises with a `!== false`
    // test rather than truthiness -- so an explicit off must survive the round trip.
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/sync-scope`)
      .send({ syncScope: [], syncCreatedByMe: false })
    const res = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/sync-scope`)
    expect(res.body.syncCreatedByMe).toBe(false)
  })

  it('refuses a scope that is not a list', async () => {
    for (const bad of ['location-a', 42, { a: 1 }, null, undefined]) {
      const res = await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/sync-scope`).send({ syncScope: bad })
      expect(res.status).toBe(400)
    }
  })

  it('writes scope to the server-only store', async () => {
    const scope = [scopeEntry('school-x')]
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/sync-scope`).send({ syncScope: scope })
    const stored = docsOf(DEVICES_DB).get(`user-trust:${USER}`)
    expect(stored.syncScope).toEqual(scope)
  })

  it('keeps trust and scope on the same record without either erasing the other', async () => {
    const scope = [scopeEntry('school-x')]
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'trusted' })
    await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/user/${USER}/sync-scope`).send({ syncScope: scope })
    const trust = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/trust`)
    const scope2 = await as(SECURITY_ADMIN, 'get', `/app/${GROUP}/user/${USER}/sync-scope`)
    expect(trust.body.trustState).toBe('trusted')
    expect(scope2.body.syncScope).toEqual(scope)
  })
})

describe('locking and unlocking a device', () => {

  it('locks a device with the default drain-then-lock policy', async () => {
    const res = await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})
    expect(res.status).toBe(200)
    const doc = docsOf(DEVICES_DB).get(DEVICE)
    expect(doc.locked).toBe(true)
    expect(doc.lock).toMatchObject({ policy: 'drainThenLock', scope: 'device', drained: false })
    expect(doc.lock.lockedAt).toEqual(expect.any(Number))
  })

  it('honours an immediate policy, which skips the final drain', async () => {
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({ policy: 'immediate' })
    const state = await as(null, 'get', `/probe/${GROUP}/device/${DEVICE}/lock-state`)
    expect(state.body).toMatchObject({ locked: true, drainAllowed: false })
  })

  it('grants exactly one final drain under drain-then-lock, and not a second', async () => {
    // The whole reason the policy exists: a locked tablet must not lose unsynced work.
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})
    expect((await as(null, 'get', `/probe/${GROUP}/device/${DEVICE}/lock-state`)).body.drainAllowed).toBe(true)
    await as(null, 'post', `/probe/${GROUP}/device/${DEVICE}/lock-drain-complete`).send({})
    expect((await as(null, 'get', `/probe/${GROUP}/device/${DEVICE}/lock-state`)).body.drainAllowed).toBe(false)
  })

  it('accepts the lock-screen message once and never replaces it', async () => {
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})
    await as(null, 'post', `/probe/${GROUP}/device/${DEVICE}/lock-drain-complete`).send({ message: 'first' })
    await as(null, 'post', `/probe/${GROUP}/device/${DEVICE}/lock-drain-complete`).send({ message: 'second' })
    expect(docsOf(DEVICES_DB).get(DEVICE).lock.message.text).toBe('first')
  })

  it('truncates a message rather than storing whatever arrives', async () => {
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})
    await as(null, 'post', `/probe/${GROUP}/device/${DEVICE}/lock-drain-complete`).send({ message: 'x'.repeat(5000) })
    expect(docsOf(DEVICES_DB).get(DEVICE).lock.message.text).toHaveLength(2000)
  })

  it('scopes a lock to one user when asked', async () => {
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({ scope: 'user', userProfileId: USER })
    expect(docsOf(DEVICES_DB).get(DEVICE).lock).toMatchObject({ scope: 'user', userProfileId: USER })
  })

  it('drops the user id when the lock is not user-scoped, so a device lock cannot look partial', async () => {
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({ scope: 'device', userProfileId: USER })
    expect(docsOf(DEVICES_DB).get(DEVICE).lock.userProfileId).toBeUndefined()
  })

  it('fails CLOSED on an unrecognised scope or policy', async () => {
    // Neither field is validated, and that is safe only because the enforcement comparisons are
    // positive: `scope === 'user'` and `policy === 'drainThenLock'`. An unknown scope therefore locks
    // the whole device, and an unknown policy grants no drain. Pinned so a refactor cannot invert it.
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({ scope: 'nonsense', policy: 'nonsense' })
    const doc = docsOf(DEVICES_DB).get(DEVICE)
    expect(doc.locked).toBe(true)
    expect(doc.lock.userProfileId).toBeUndefined()
    const state = await as(null, 'get', `/probe/${GROUP}/device/${DEVICE}/lock-state`)
    expect(state.body.drainAllowed).toBe(false)
  })

  it('unlocks, clearing the lock metadata as well as the flag', async () => {
    await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})
    const res = await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/unlock`).send({})
    expect(res.status).toBe(200)
    const doc = docsOf(DEVICES_DB).get(DEVICE)
    expect(doc.locked).toBe(false)
    expect(doc.lock).toBeUndefined()
  })

  it('unlocking an unlocked device is a no-op, not an error', async () => {
    expect((await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/unlock`).send({})).status).toBe(200)
  })

  it('reports locked:false for a device that was never locked', async () => {
    const res = await as(null, 'get', `/probe/${GROUP}/device/${DEVICE}/lock-state`)
    expect(res.body).toEqual({ locked: false })
  })

  it('500s rather than inventing a device that does not exist', async () => {
    expect((await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/device/device-nope/lock`).send({})).status).toBe(500)
    expect(docsOf(DEVICES_DB).has('device-nope')).toBe(false)
  })
})

describe('the gates on this family', () => {

  it('refuses an anonymous caller', async () => {
    expect((await as(null, 'get', `/app/${GROUP}/improved-devices`)).status).toBe(401)
    expect((await as(null, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'trusted' })).status).toBe(401)
    expect((await as(null, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})).status).toBe(401)
  })

  it('refuses an admin of ANOTHER group holding both permissions', async () => {
    expect((await as(STRANGER, 'get', `/app/${GROUP}/improved-devices`)).status).toBe(403)
    expect((await as(STRANGER, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'trusted' })).status).toBe(403)
    expect((await as(STRANGER, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})).status).toBe(403)
    expect((await as(STRANGER, 'post', `/app/${GROUP}/user/${USER}/sync-scope`).send({ syncScope: [] })).status).toBe(403)
  })

  it('refuses a member of this group with neither permission', async () => {
    expect((await as(NOBODY, 'get', `/app/${GROUP}/improved-devices`)).status).toBe(403)
    expect((await as(NOBODY, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})).status).toBe(403)
  })

  it('keeps the two permissions distinct: devices is not security', async () => {
    // An operator who manages tablets is not thereby allowed to change who may sync what.
    expect((await as(DEVICE_ADMIN, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'trusted' })).status).toBe(403)
    expect((await as(SECURITY_ADMIN, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})).status).toBe(403)
  })

  it('changes nothing when a gate refuses', async () => {
    await as(STRANGER, 'post', `/app/${GROUP}/device/${DEVICE}/lock`).send({})
    await as(NOBODY, 'post', `/app/${GROUP}/user/${USER}/trust`).send({ trustState: 'blocked' })
    const doc = docsOf(DEVICES_DB).get(DEVICE)
    expect(doc.locked).toBeUndefined()
    expect(docsOf(DEVICES_DB).has(`user-trust:${USER}`)).toBe(false)
  })
})

describe('where the device lock is actually enforced', () => {

  const fs = require('fs')
  const path = require('path')
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')

  it('is read by the credential and sync paths, so `locked` is not a flag nobody honours', () => {
    expect(read('routes/device-credential-issue.js')).toMatch(/device\.locked/)
    expect(read('modules/sync/controllers/sync-session/sync-session-v2.controller.ts')).toMatch(/locked === true/)
  })

  it('is NOT enforced by has-device-not-locked.js, which is mounted nowhere', () => {
    // Scaffold, and its own header says so. Recorded here rather than deleted, because deleting it is
    // a decision about the design of the lock and not a test's business -- but a reader who finds it
    // must not conclude the lock is unenforced, nor that adding a mount is a no-op.
    expect(read('express-app.js')).not.toMatch(/has-device-not-locked/)
    expect(fs.existsSync(path.join(__dirname, '..', 'middleware/has-device-not-locked.js'))).toBe(true)
  })
})
