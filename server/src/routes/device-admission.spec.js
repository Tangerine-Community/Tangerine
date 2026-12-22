/**
 * An admin who confirms a device row must admit that device, once. The grant is keyed on the pair (deviceId AND userProfileId),
 * not the profile id alone (it is not a secret), and `issue` accepts it in place of a renewal proof.
 * Asserts the admit case and the four non-admits: another device, another user, a second use, and a confirmation naming no device.
 */
jest.mock('../create-group-database.js', () => ({
  createServerOnlyGroupDatabase: async () => ({ ok: true }),
  createGroupDatabase: async () => ({ ok: true })
}))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

/** dbName -> Map(docId -> doc), so a write to the wrong database is detectable. */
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
      post: async (doc) => { const id = doc._id || ('doc-' + (docs.size + 1)); docs.set(id, { ...doc, _id: id }); return { ok: true, id } },
      remove: async (doc) => { docs.delete(doc._id); return { ok: true } },
      allDocs: async () => ({ rows: [...docs.values()].map(doc => ({ id: doc._id, doc })) }),
      find: async (opts) => {
        const wanted = opts && opts.selector && opts.selector['form.id']
        let rows = [...docs.values()].filter(d => d.form && d.form.id === wanted)
        if (opts && opts.limit) { rows = rows.slice(0, opts.limit) }
        return { docs: JSON.parse(JSON.stringify(rows)) }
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

const GROUP = 'group-sunrise'
const DEVICE = 'device-tablet-7'
const OTHER_DEVICE = 'device-tablet-9'
const USER = 'user-profile-teacher-1'
const OTHER_USER = 'user-profile-teacher-2'
const DEVICES_DB = GROUP + '-devices'

const improvedDeviceRoutes = require('./improved-devices.js')
const deviceCredentialRoutes = require('./device-credential-issue.js')

const app = express()
app.use(cookieParser())
app.use(express.json())
// Mounted as express-app.js mounts them, minus the issue route's rate limiter and
// `hasDeviceOrUploadToken` — both have their own suites. What this file tests is what an admin's
// Confirm grants and what it refuses to grant.
app.post('/app/:groupId/device/:deviceId/credential/issue', deviceCredentialRoutes.issue)
app.post('/app/:groupId/user/:userProfileId/trust', isAuthenticated, permitOnGroupIf('can_access_security'), improvedDeviceRoutes.setUserTrust)

const SECURITY_ADMIN = createLoginJWT({
  username: 'admin',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: ['can_access_security'] }]
  }
})

const profileDoc = (id, username, name) => ({
  _id: id,
  form: { id: 'user-profile' },
  items: [{ inputs: [{ name: 'username', value: username }, { name: 'name', value: name }] }]
})

/** A group whose registration lock is ON — the configuration that produced the live deadlock. */
const lockGroupWithEntryCode = () => docsOf('groups').set(GROUP, {
  _id: GROUP,
  config: { improvedSync: { entryCode: 'SUNRISE24', registrationMode: 'closed' } }
})

const issueOn = (deviceId, userProfileId, body = {}) => request(app)
  .post('/app/' + GROUP + '/device/' + deviceId + '/credential/issue')
  .send({ username: 'teacher1', userProfileId, inventory: { appVersion: '3.50.2' }, ...body })

/** What the editor sends when the admin presses Confirm on a DEVICE row. */
const confirm = (userProfileId, body) => request(app)
  .post('/app/' + GROUP + '/user/' + userProfileId + '/trust')
  .set('Authorization', SECURITY_ADMIN)
  .send(body)

const bindingFor = (deviceId, userProfileId) => {
  const device = docsOf(DEVICES_DB).get(deviceId)
  if (!device || !Array.isArray(device.authorizedUsers)) { return null }
  return device.authorizedUsers.find(u => u.userProfileId === userProfileId) || null
}

/** The live situation: a refused tablet sitting in the listing with the user already trusted. */
async function aRefusedTabletAwaitingApproval () {
  lockGroupWithEntryCode()
  docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))
  docsOf(GROUP).set(OTHER_USER, profileDoc(OTHER_USER, 'teacher2', 'Juma Ali'))
  const refused = await issueOn(DEVICE, USER)
  expect(refused.status).toBe(403)
  return refused.body.error
}

beforeEach(() => {
  for (const name of Object.keys(stores)) { delete stores[name] }
})

describe('confirming a device row admits that device, once', () => {
  it('is what the admin is up against: trust alone leaves the tablet refused', async () => {
    await aRefusedTabletAwaitingApproval()
    // Trust WITHOUT naming the device — what the route did before this finding.
    const res = await confirm(USER, { trustState: 'trusted' })
    expect(res.status).toBe(200)

    const retry = await issueOn(DEVICE, USER)
    expect(retry.status).toBe(403)
    expect(retry.body.error).toBe('sign_in_required')
  })

  it('admits the device the admin was looking at, with no code and no renewal proof', async () => {
    await aRefusedTabletAwaitingApproval()

    const res = await confirm(USER, { trustState: 'trusted', deviceId: DEVICE })
    expect(res.status).toBe(200)
    expect(res.body.deviceAdmitted).toBe(true)

    const retry = await issueOn(DEVICE, USER)
    expect(retry.status).toBe(200)
    expect(retry.body.trustState).toBe('trusted')
    expect(typeof retry.body.accessToken).toBe('string')
    expect(typeof retry.body.refreshToken).toBe('string')
  })

  it('admits through the registration lock as well, not only through sign-in', async () => {
    // No trust on record at all, and the group requires an entry code: the FIRST refusal an admin
    // sees on a fresh server. Confirming the row must be enough on its own.
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))
    const refused = await issueOn(DEVICE, USER)
    expect(refused.body.error).toBe('registration_code_required')
    // The admission is what admits; drop the trust the confirm wrote so this proves the admission and
    // not the trust store.
    await confirm(USER, { trustState: 'trusted', deviceId: DEVICE })
    const trustDoc = docsOf(DEVICES_DB).get('user-trust:' + USER)
    delete trustDoc.syncTrustState
    docsOf(DEVICES_DB).set('user-trust:' + USER, trustDoc)

    const retry = await issueOn(DEVICE, USER)
    expect(retry.status).toBe(200)
    expect(retry.body.trustState).toBe('trusted')
  })

  it('is single use: the admission does not survive its own success', async () => {
    await aRefusedTabletAwaitingApproval()
    await confirm(USER, { trustState: 'trusted', deviceId: DEVICE })
    expect((await issueOn(DEVICE, USER)).status).toBe(200)

    // A second issue with no renewal proof is the stranger case again — a real tablet sends the
    // refresh token it was just handed, so this costs a legitimate device nothing.
    const again = await issueOn(DEVICE, USER)
    expect(again.status).toBe(403)
    expect(again.body.error).toBe('sign_in_required')
    expect(bindingFor(DEVICE, USER).adminAdmittedAt).toBeUndefined()
  })

  it('admits no OTHER device, which is the whole reason it is keyed on the device', async () => {
    await aRefusedTabletAwaitingApproval()
    await confirm(USER, { trustState: 'trusted', deviceId: DEVICE })

    const stranger = await issueOn(OTHER_DEVICE, USER)
    expect(stranger.status).toBe(403)
    expect(stranger.body.error).toBe('sign_in_required')
  })

  it('admits no OTHER user on the admitted device', async () => {
    await aRefusedTabletAwaitingApproval()
    docsOf(DEVICES_DB).set('user-trust:' + OTHER_USER, {
      _id: 'user-trust:' + OTHER_USER, type: 'user-trust', userProfileId: OTHER_USER, syncTrustState: 'trusted'
    })
    await confirm(USER, { trustState: 'trusted', deviceId: DEVICE })

    const res = await issueOn(DEVICE, OTHER_USER, { username: 'teacher2' })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('sign_in_required')
  })

  it('grants nothing when the admin confirms a user with no device row', async () => {
    // The "No device assigned" section of the same screen. There is no device to admit, and inventing
    // one would admit whichever tablet asked next.
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))

    const res = await confirm(USER, { trustState: 'trusted' })
    expect(res.status).toBe(200)
    expect(res.body.deviceAdmitted).toBe(false)
    expect(bindingFor(DEVICE, USER)).toBeNull()
  })

  it('grants nothing on lock or block, whichever row was named', async () => {
    await aRefusedTabletAwaitingApproval()
    for (const trustState of ['locked', 'blocked', 'unconfirmed']) {
      const res = await confirm(USER, { trustState, deviceId: DEVICE })
      expect(res.status).toBe(200)
      expect(res.body.deviceAdmitted).toBe(false)
      expect(bindingFor(DEVICE, USER).adminAdmittedAt).toBeUndefined()
    }
  })

  it('writes nothing for a deviceId that names no device document', async () => {
    // The deviceId arrives in a request body. It may only ever select an existing row, never create
    // one: a route that created a document for any id would let an authenticated caller pre-admit a
    // device that has not asked for anything yet.
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))

    const res = await confirm(USER, { trustState: 'trusted', deviceId: 'device-invented-by-caller' })
    expect(res.status).toBe(200)
    expect(res.body.deviceAdmitted).toBe(false)
    expect(docsOf(DEVICES_DB).get('device-invented-by-caller')).toBeUndefined()
  })

  it('does not let an admitted device choose its own sync scope', async () => {
    // An admission says "this tablet is hers", not "believe what this tablet sends". Scope is an
    // admin-authored fact, and a first-run seed is only for a profile with no record at all.
    await aRefusedTabletAwaitingApproval()
    await confirm(USER, { trustState: 'trusted', deviceId: DEVICE })

    const res = await issueOn(DEVICE, USER, { syncScope: ['location:everywhere'], syncCreatedByMe: false })
    expect(res.status).toBe(200)
    expect(res.body.syncScope).toEqual([])
    const stored = docsOf(DEVICES_DB).get('user-trust:' + USER)
    expect(stored.syncScope === undefined || stored.syncScope.length === 0).toBe(true)
  })

  it('still refuses a locked user, admission or not', async () => {
    // Trust states are the more restrictive fact. An admission is a statement about the DEVICE; it
    // must not survive a later decision about the USER.
    await aRefusedTabletAwaitingApproval()
    await confirm(USER, { trustState: 'trusted', deviceId: DEVICE })
    await confirm(USER, { trustState: 'locked' })

    const res = await issueOn(DEVICE, USER)
    expect(res.status).toBe(423)
    expect(res.body.error).toBe('user_locked')
  })
})

/**
 * The editor half: the screen must name the device and keep Confirm enabled once trust has landed.
 * Read from source with `fs` because the editor's karma runner cannot see template text (no raw-loader).
 */
describe('the editor names the device the admin confirmed', () => {
  const fs = require('fs')
  const path = require('path')
  const dir = path.join(__dirname, '..', '..', '..', 'editor', 'src', 'app', 'groups')
  const template = () => fs.readFileSync(path.join(dir, 'group-improved-devices', 'group-improved-devices.component.html'), 'utf8')
  const service = () => fs.readFileSync(path.join(dir, 'services', 'group-devices.service.ts'), 'utf8')

  it('passes the device row to Confirm', () => {
    expect(template()).toMatch(/setTrust\(user,\s*'trusted',\s*device\)/)
  })

  it('leaves Confirm reachable for a trusted user who has never been issued a credential here', () => {
    // Disabling on `trustState === 'trusted'` alone hides the fix from the admin.
    // Anchored on the row button (found by its click); an earlier bulk Confirm has different disabled logic.
    const html = template()
    const click = html.indexOf("setTrust(user, 'trusted', device)")
    expect(click).toBeGreaterThan(-1)
    const button = html.slice(0, click)
    const lastDisabled = button.lastIndexOf('[disabled]')
    expect(lastDisabled).toBeGreaterThan(-1)
    expect(button.slice(lastDisabled)).toMatch(/neverIssued\(user\)/)
  })

  it('does not name a device for Lock or Block', () => {
    // Those are the opposite decision. Passing a device there would say the admin admitted the very
    // tablet they were shutting out.
    expect(template()).toMatch(/setTrust\(user,\s*'locked'\)/)
    expect(template()).toMatch(/setTrust\(user,\s*'blocked'\)/)
  })

  it('sends deviceId in the trust request, and only when there is one', () => {
    const source = service()
    expect(source).toMatch(/setUserTrust\s*\([^)]*deviceId\?\s*:\s*string/)
    expect(source).toMatch(/if \(deviceId\) \{ body\.deviceId = deviceId \}/)
  })
})
