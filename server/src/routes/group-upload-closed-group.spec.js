/**
 * A group that requires a code refuses (403) uploads whose author (last `userProfileId` input, or the profile doc itself) has no trust record.
 * Closed group admits `trusted` only; an open group with an entry code also admits `unconfirmed`; `locked`/`blocked` are refused everywhere.
 * Mounted as in express-app.js over supertest; fake PouchDB and a fake `db.js` keyed `<dbName>/<docId>`.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('./log-upload.js', () => jest.fn())
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../device-credential', () => ({
  issueDeviceCredential: () => ({}),
  refreshDeviceAccessToken: () => ({}),
  verifyDeviceRefreshToken: () => ({})
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({ hasActiveAccount: true, optedOut: false }),
  verifyAccountPassword: async () => ({ ok: false }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

/** What the readers see: the group's devices DB, the group DB, and the groups metadata DB. */
const stores = { devices: new Map(), group: new Map(), groups: new Map() }
const failures = { groupsRead: false }

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = name.endsWith('-devices') ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      if (name === 'groups' && failures.groupsRead) { const e = new Error('timeout'); e.status = 500; throw e }
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    async put (doc) { store.set(doc._id, doc); return { ok: true } },
    // Only the end-to-end registration calls reach these; nothing in them is token- or form-keyed.
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } },
    async query () { return { rows: [] } }
  }
})

/** Every doc the upload handler wrote, keyed `<dbName>/<docId>`. */
const written = new Map()

jest.mock('../db.js', () => {
  return function DB (name) {
    return {
      get: async (id) => {
        // The upload token admits only a group listed in `groups` (audit run-3 #19).
        if (name === 'groups' && id === 'group-closed') { return { _id: id } }
        if (written.has(`${name}/${id}`)) { return written.get(`${name}/${id}`) }
        throw Object.assign(new Error('missing'), { status: 404 })
      },
      put: async (doc) => { written.set(`${name}/${doc._id}`, { ...doc, _rev: '1-x' }); return { ok: true, id: doc._id } },
      post: async (doc) => { written.set(`${name}/generated`, doc); return { ok: true, id: 'generated' } }
    }
  }
})

const express = require('express')
const request = require('supertest')
const pako = require('pako')
const { largeJson, largeText } = require('../security/body-limits.js')

const TOKEN = 'upload-token-for-this-suite'
const GROUP = 'group-closed'

const deflatedBody = (packet) => Buffer.from(pako.deflate(JSON.stringify(packet))).toString('latin1')

const appFor = (handlerPath) => {
  const hasUploadToken = require('../middleware/has-upload-token.js')
  const app = express()
  app.post('/api/:groupId/upload', hasUploadToken, largeJson, largeText, require(handlerPath))
  app.post('/upload/:groupId', hasUploadToken, largeJson, largeText, require(handlerPath))
  return app
}

const settings = (improvedSync) => stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync } })
const admitted = (id, syncTrustState = 'trusted') =>
  stores.devices.set(`user-trust:${id}`, { _id: `user-trust:${id}`, type: 'user-trust', userProfileId: id, syncTrustState })

/** A response as the tablet's push sends it: the pusher's profile id stamped as the last input. */
const response = (id, ...stampedBy) => ({
  _id: id,
  collection: 'TangyFormResponse',
  form: { id: 'class-registration' },
  items: [{ inputs: [{ name: 'q1', value: 'a' }, ...stampedBy.map(p => ({ name: 'userProfileId', value: p }))] }]
})
const profileDoc = (id) => ({
  _id: id,
  collection: 'TangyFormResponse',
  form: { id: 'user-profile' },
  items: [{ inputs: [{ name: 'display_name', value: 'x' }, { name: 'userProfileId', value: id }] }]
})

const HANDLERS = [
  ['group-upload.js', './group-upload.js'],
  ['group-upload-without-get-rev.js', './group-upload-without-get-rev.js']
]

describe.each(HANDLERS)('closed-group upload author gate — %s', (_label, handlerPath) => {
  let app
  const upload = (doc, path = `/api/${GROUP}/upload`) => request(app)
    .post(path)
    .set('Authorization', TOKEN)
    .set('Content-Type', 'text/plain')
    .send(deflatedBody({ doc }))

  beforeEach(() => {
    process.env.T_UPLOAD_TOKEN = TOKEN
    written.clear()
    stores.devices.clear()
    stores.group.clear()
    stores.groups.clear()
    failures.groupsRead = false
    app = appFor(handlerPath)
  })

  describe('closed registration', () => {
    beforeEach(() => settings({ registrationMode: 'closed' }))

    it('refuses the user-profile doc of somebody the server never admitted', async () => {
      const res = await upload(profileDoc('p-stranger'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-stranger`)).toBe(false)
    })

    it('refuses her records too', async () => {
      const res = await upload(response('r1', 'p-stranger'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('refuses on the /upload/:groupId mount as well', async () => {
      const res = await upload(response('r1', 'p-stranger'), `/upload/${GROUP}`)
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('judges the pusher, which is the LAST stamp on the doc', async () => {
      admitted('p-known')
      const res = await upload(response('r1', 'p-known', 'p-stranger'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('takes a record from a trusted user', async () => {
      admitted('p-known')
      const res = await upload(response('r1', 'p-known'))
      expect(res.status).toBe(200)
      expect(written.get(`${GROUP}/r1`)._id).toBe('r1')
    })

    it('refuses a record from an unconfirmed user: she waits for an admin', async () => {
      admitted('p-waiting', 'unconfirmed')
      const res = await upload(response('r1', 'p-waiting'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('refuses the profile of an unconfirmed user', async () => {
      admitted('p-waiting', 'unconfirmed')
      const res = await upload(profileDoc('p-waiting'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-waiting`)).toBe(false)
    })

    it('refuses a user unconfirmed only on the legacy profile field', async () => {
      stores.group.set('p-legacy', { _id: 'p-legacy', form: { id: 'user-profile' }, syncTrustState: 'unconfirmed' })
      const res = await upload(response('r1', 'p-legacy'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('takes the profile of an admitted user', async () => {
      admitted('p-known')
      const res = await upload(profileDoc('p-known'))
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/p-known`)).toBe(true)
    })

    it('refuses a record from a user trusted only on the profile field: trust is read only from the store', async () => {
      stores.group.set('p-legacy', { _id: 'p-legacy', form: { id: 'user-profile' }, syncTrustState: 'trusted' })
      const res = await upload(response('r1', 'p-legacy'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('refuses when the settings cannot be read, rather than reading the group as open', async () => {
      failures.groupsRead = true
      const res = await upload(response('r1', 'p-stranger'))
      expect(res.status).toBeGreaterThanOrEqual(500)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })
  })

  describe('closed registration WITH an entry code configured', () => {
    beforeEach(() => settings({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true }))

    it('refuses an unadmitted author', async () => {
      const res = await upload(response('r1', 'p-stranger'))
      expect(res.status).toBe(403)
    })

    it('refuses a user who registered with the group code and is still unconfirmed', async () => {
      admitted('p-code', 'unconfirmed')
      const res = await upload(response('r1', 'p-code'))
      expect(res.status).toBe(403)
    })

    it('takes a user who claimed her profile with a personal QR (trusted)', async () => {
      admitted('p-qr', 'trusted')
      const res = await upload(response('r1', 'p-qr'))
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r1`)).toBe(true)
    })
  })

  describe('what counts as the author', () => {
    beforeEach(() => settings({ registrationMode: 'closed' }))

    it('refuses a user-profile doc for a stranger, even pushed under an admitted user\'s stamp', async () => {
      admitted('p-known')
      const doc = profileDoc('p-stranger')
      doc.items[0].inputs = [{ name: 'userProfileId', value: 'p-known' }]
      const res = await upload(doc)
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-stranger`)).toBe(false)
    })

    it('takes a record whose earlier stamp is a stranger but whose pusher is admitted', async () => {
      admitted('p-known')
      const res = await upload(response('r1', 'p-stranger', 'p-known'))
      expect(res.status).toBe(200)
    })

    it('takes an admitted user\'s profile doc that carries no stamp (the doc itself is the author)', async () => {
      admitted('p-known')
      const res = await upload({ _id: 'p-known', collection: 'TangyFormResponse', form: { id: 'user-profile' }, items: [{ inputs: [] }] })
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/p-known`)).toBe(true)
    })
  })

  // Leaving the stamp off must not be a way past the gate: the body decides who the author is.
  describe('a doc with no author, on a closed group', () => {
    const unstamped = (extra = {}) => ({ _id: 'r-unstamped', collection: 'TangyFormResponse', form: { id: 'class-registration' }, items: [{ inputs: [] }], ...extra })

    beforeEach(() => settings({ registrationMode: 'closed' }))

    it('refuses a record with no userProfileId stamp', async () => {
      const res = await upload(unstamped())
      expect(res.status).toBe(403)
      expect(res.body.error).toBe('author_not_admitted')
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(false)
    })

    it('refuses a record whose only stamp is empty', async () => {
      const res = await upload(unstamped({ items: [{ inputs: [{ name: 'userProfileId', value: '' }] }] }))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(false)
    })

    it('refuses a record with no items at all', async () => {
      const res = await upload({ _id: 'r-unstamped', collection: 'TangyFormResponse', form: { id: 'class-registration' } })
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(false)
    })

    it('refuses a record whose items are null or carry no inputs', async () => {
      const res = await upload(unstamped({ items: [null, {}] }))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(false)
    })

    it('ADMIT: still finds the stamp past a null item and an item with no inputs', async () => {
      admitted('p-known')
      const res = await upload(unstamped({ items: [null, {}, { inputs: [{ name: 'userProfileId', value: 'p-known' }] }] }))
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(true)
    })

    it('refuses it on the /upload/:groupId mount as well', async () => {
      const res = await upload(unstamped(), `/upload/${GROUP}`)
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(false)
    })

    it('refuses it on a closed group that also has an entry code', async () => {
      settings({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
      const res = await upload(unstamped())
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(false)
    })

    it('ADMIT: takes it on an open group with a reusable entry code (closed groups only)', async () => {
      settings({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
      const res = await upload(unstamped())
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(true)
    })

    it('ADMIT: takes it on an open group', async () => {
      settings({ registrationMode: 'open' })
      const res = await upload(unstamped())
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(true)
    })

    it('ADMIT: takes it on a group with no improved-sync settings', async () => {
      stores.groups.clear()
      const res = await upload(unstamped())
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r-unstamped`)).toBe(true)
    })
  })

  // A trust record is not admission by existing: a locked or blocked user is out of the group.
  describe('which trust states are admitted', () => {
    beforeEach(() => settings({ registrationMode: 'closed' }))

    it.each(['locked', 'blocked'])('refuses a record from a %s user', async (state) => {
      admitted('p-out', state)
      const res = await upload(response('r1', 'p-out'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it.each(['locked', 'blocked'])('refuses the profile of a %s user', async (state) => {
      admitted('p-out', state)
      const res = await upload(profileDoc('p-out'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-out`)).toBe(false)
    })

    it('refuses a trust record whose state is not one the server writes', async () => {
      admitted('p-odd', 'bogus')
      const res = await upload(response('r1', 'p-odd'))
      expect(res.status).toBe(403)
    })

    it('refuses a user with no store record, whatever the profile field says', async () => {
      stores.group.set('p-legacy', { _id: 'p-legacy', form: { id: 'user-profile' }, syncTrustState: 'blocked' })
      const res = await upload(response('r1', 'p-legacy'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('refuses a user the server store has blocked, even if the legacy profile still says trusted', async () => {
      admitted('p-mixed', 'blocked')
      stores.group.set('p-mixed', { _id: 'p-mixed', form: { id: 'user-profile' }, syncTrustState: 'trusted' })
      const res = await upload(response('r1', 'p-mixed'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it('refuses a profile doc pushed under a blocked user\'s stamp, even when the profile is admitted', async () => {
      admitted('p-known')
      admitted('p-out', 'blocked')
      const doc = profileDoc('p-known')
      doc.items[0].inputs = [{ name: 'userProfileId', value: 'p-out' }]
      const res = await upload(doc)
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-known`)).toBe(false)
    })

    it('refuses a locked user on an open group with a reusable entry code', async () => {
      settings({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
      admitted('p-out', 'locked')
      const res = await upload(response('r1', 'p-out'))
      expect(res.status).toBe(403)
    })

    it('ADMIT: takes a record from a trusted user', async () => {
      admitted('p-in', 'trusted')
      const res = await upload(response('r1', 'p-in'))
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r1`)).toBe(true)
    })

    it('refuses a record from an unconfirmed user on a closed group', async () => {
      admitted('p-in', 'unconfirmed')
      const res = await upload(response('r1', 'p-in'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it.each(['trusted', 'unconfirmed'])('ADMIT: takes a %s user on an open group with a reusable entry code', async (state) => {
      settings({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
      admitted('p-in', state)
      const res = await upload(response('r1', 'p-in'))
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r1`)).toBe(true)
    })

    it('ADMIT: takes a record whose earlier stamp is blocked but whose pusher is trusted', async () => {
      admitted('p-out', 'blocked')
      admitted('p-in', 'trusted')
      const res = await upload(response('r1', 'p-out', 'p-in'))
      expect(res.status).toBe(200)
    })

  })

  // Locked and blocked users are out of the group whatever its registration mode.
  describe('a locked or blocked user, on any group', () => {
    const MODES = [
      ['an open group', { registrationMode: 'open' }],
      ['an open group with a non-reusable code', { registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: false }],
      ['a group with no improved-sync settings', null]
    ]
    const STATES = ['locked', 'blocked']
    const cases = MODES.flatMap(([label, config]) => STATES.map(state => [state, label, config]))

    it.each(cases)('refuses a record from a %s user on %s', async (state, _label, config) => {
      if (config) { settings(config) }
      admitted('p-out', state)
      const res = await upload(response('r1', 'p-out'))
      expect(res.status).toBe(403)
      expect(res.body.error).toBe('author_not_admitted')
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it.each(cases)('refuses the profile of a %s user on %s', async (state, _label, config) => {
      if (config) { settings(config) }
      admitted('p-out', state)
      const res = await upload(profileDoc('p-out'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-out`)).toBe(false)
    })

    it('ignores a block written only on the profile field, on an open group (the rc-5 upgrade copied real ones into the store)', async () => {
      settings({ registrationMode: 'open' })
      stores.group.set('p-legacy', { _id: 'p-legacy', form: { id: 'user-profile' }, syncTrustState: 'blocked' })
      const res = await upload(response('r1', 'p-legacy'))
      expect(res.status).toBe(200)
    })

    it('refuses on the /upload/:groupId mount as well', async () => {
      settings({ registrationMode: 'open' })
      admitted('p-out', 'blocked')
      const res = await upload(response('r1', 'p-out'), `/upload/${GROUP}`)
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/r1`)).toBe(false)
    })

    it.each(['trusted', 'unconfirmed'])('ADMIT: takes a %s user on an open group', async (state) => {
      settings({ registrationMode: 'open' })
      admitted('p-in', state)
      const res = await upload(response('r1', 'p-in'))
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/r1`)).toBe(true)
    })

    it('ADMIT: takes a record on an open group whose earlier stamp is blocked but whose pusher is not', async () => {
      settings({ registrationMode: 'open' })
      admitted('p-out', 'blocked')
      const res = await upload(response('r1', 'p-out', 'p-stranger'))
      expect(res.status).toBe(200)
    })
  })

  describe('end to end: what the server decided at registration is what upload honours', () => {
    const issue = require('./device-credential-issue.js').issue
    const register = (body) => {
      let status = 200
      const res = { status (code) { status = code; return this }, send () { return this } }
      return issue({ params: { groupId: GROUP, deviceId: 'device-1' }, body }, res).then(() => status)
    }

    it('a code-less registration refused on a closed group cannot then upload her profile', async () => {
      settings({ registrationMode: 'closed' })
      expect(await register({ username: 'newcomer', userProfileId: 'p-new' })).toBe(403)
      const res = await upload(profileDoc('p-new'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-new`)).toBe(false)
    })

    it('a registration with the valid group code lands unconfirmed and cannot upload yet', async () => {
      settings({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
      expect(await register({ username: 'newcomer', userProfileId: 'p-new', entryCode: 'SCHOOL2026' })).toBe(200)
      const res = await upload(profileDoc('p-new'))
      expect(res.status).toBe(403)
      expect(written.has(`${GROUP}/p-new`)).toBe(false)
    })

    it('ADMIT: once an admin confirms her, the same profile uploads', async () => {
      settings({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
      expect(await register({ username: 'newcomer', userProfileId: 'p-new', entryCode: 'SCHOOL2026' })).toBe(200)
      admitted('p-new', 'trusted')
      const res = await upload(profileDoc('p-new'))
      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/p-new`)).toBe(true)
    })
  })

  it('takes anything when a code is configured but not reusable on an open group (no lock)', async () => {
    settings({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: false })
    const res = await upload(response('r1', 'p-stranger'))
    expect(res.status).toBe(200)
  })

  it('takes an unadmitted author in an open group even with an entry code, since a code is optional there', async () => {
    settings({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const res = await upload(response('r1', 'p-stranger'))
    expect(res.status).toBe(200)
  })

  it('refuses an unadmitted author when an entry code is configured on a closed group', async () => {
    settings({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const res = await upload(response('r1', 'p-stranger'))
    expect(res.status).toBe(403)
    expect(written.has(`${GROUP}/r1`)).toBe(false)
  })

  it('takes anything in an open group, where a code-less registration is allowed', async () => {
    settings({ registrationMode: 'open' })
    const res = await upload(response('r1', 'p-stranger'))
    expect(res.status).toBe(200)
    expect(written.has(`${GROUP}/r1`)).toBe(true)
  })

  it('takes anything in a group with no improved-sync settings (legacy groups)', async () => {
    const res = await upload(response('r1', 'p-stranger'))
    expect(res.status).toBe(200)
    expect(written.has(`${GROUP}/r1`)).toBe(true)
  })
})

describe.each(HANDLERS)('the trust stamp on an uploaded user-profile is the server\'s, not the client\'s — %s', (_label, handlerPath) => {
  // The uploaded profile body is attacker-controlled: the stored `syncTrustState` always wins; `syncScope` is untouched.
  let app
  const upload = (doc) => request(app).post(`/api/${GROUP}/upload`).set('Authorization', TOKEN)
    .set('Content-Type', 'text/plain').send(deflatedBody({ doc }))
  const scope = [{ path: [{ level: 'school', value: 's1' }] }]
  const stamped = (id, syncTrustState) => ({ ...profileDoc(id), syncTrustState, syncScope: scope })

  beforeEach(() => {
    process.env.T_UPLOAD_TOKEN = TOKEN
    written.clear(); stores.devices.clear(); stores.group.clear(); stores.groups.clear()
    failures.groupsRead = false
    settings({ registrationMode: 'open' })
    app = appFor(handlerPath)
  })

  it('drops a trust stamp on a profile the server has never seen, and keeps its scope', async () => {
    expect((await upload(stamped('p-new', 'trusted'))).status).toBe(200)
    const doc = written.get(`${GROUP}/p-new`)
    expect(doc.syncTrustState).toBeUndefined()
    expect(doc.syncScope).toEqual(scope)
  })

  it('keeps the server\'s own stamp when the device sends its profile back', async () => {
    written.set(`${GROUP}/p-old`, { ...profileDoc('p-old'), _rev: '1-a', syncTrustState: 'trusted' })
    expect((await upload({ ...stamped('p-old', 'trusted'), _rev: '1-a' })).status).toBe(200)
    expect(written.get(`${GROUP}/p-old`).syncTrustState).toBe('trusted')
  })

  it('does not let a device raise the stamp the server holds', async () => {
    written.set(`${GROUP}/p-blocked`, { ...profileDoc('p-blocked'), _rev: '1-a', syncTrustState: 'blocked' })
    await upload({ ...stamped('p-blocked', 'trusted'), _rev: '1-a' })
    expect(written.get(`${GROUP}/p-blocked`).syncTrustState).toBe('blocked')
  })
})
