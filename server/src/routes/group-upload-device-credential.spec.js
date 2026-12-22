/**
 * In an improved-sync group an upload carries the tablet's own device credential (`x-device-credential`) next to the
 * upload token. Every author in the doc must be the credential's user, a new doc's `createdBy` must be that user, and an
 * existing doc's `createdBy` can be neither added nor changed. Legacy groups keep the upload token alone.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('./log-upload.js', () => jest.fn())
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../device-credential', () => ({
  credentialIsForGroup: jest.requireActual('../device-credential').credentialIsForGroup,
  issueDeviceCredential: () => ({}),
  refreshDeviceAccessToken: () => ({}),
  verifyDeviceRefreshToken: () => null,
  verifyDeviceAccessToken: (token) => {
    const parts = String(token || '').split(':')
    return parts.length === 4 && parts[0] === 'access' ? { deviceId: parts[1], userProfileId: parts[2], groupId: parts[3] } : null
  }
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({ hasActiveAccount: true, optedOut: false }),
  verifyAccountPassword: async () => ({ ok: false }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const stores = { devices: new Map(), group: new Map(), groups: new Map() }

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = name.endsWith('-devices') ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    async put (doc) { store.set(doc._id, doc); return { ok: true } },
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } },
    async query () { return { rows: [] } }
  }
})

/** Every doc in the group and devices databases, keyed `<dbName>/<docId>`. */
const written = new Map()

jest.mock('../db.js', () => {
  return function DB (name) {
    return {
      get: async (id) => {
        if (name === 'groups' && (id === 'group-imp' || id === 'group-leg')) { return { _id: id } }
        if (written.has(`${name}/${id}`)) { return written.get(`${name}/${id}`) }
        throw Object.assign(new Error('missing'), { status: 404 })
      },
      put: async (doc) => { written.set(`${name}/${doc._id}`, { ...doc, _rev: '1-x' }); return { ok: true, id: doc._id } }
    }
  }
})

const express = require('express')
const request = require('supertest')
const pako = require('pako')
const { largeJson, largeText } = require('../security/body-limits.js')

const TOKEN = 'upload-token-for-this-suite'
const IMPROVED = 'group-imp'
const LEGACY = 'group-leg'
const ME = 'p-me'
const OTHER = 'p-other'

const deflatedBody = (packet) => Buffer.from(pako.deflate(JSON.stringify(packet))).toString('latin1')
const credential = (userProfileId = ME, groupId = IMPROVED, deviceId = 'dev-1') => `access:${deviceId}:${userProfileId}:${groupId}`

const response = (id, stampedBy, extra = {}) => ({
  _id: id,
  collection: 'TangyFormResponse',
  form: { id: 'class-registration' },
  items: [{ inputs: [{ name: 'q1', value: 'a' }, { name: 'userProfileId', value: stampedBy }] }],
  ...extra
})
const profileDoc = (id) => ({ _id: id, collection: 'TangyFormResponse', form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'userProfileId', value: id }] }] })

const HANDLERS = [
  ['group-upload.js', './group-upload.js'],
  ['group-upload-without-get-rev.js', './group-upload-without-get-rev.js']
]

describe.each(HANDLERS)('upload bound to the device credential — %s', (_label, handlerPath) => {
  let app
  const upload = (doc, { group = IMPROVED, cred } = {}) => {
    const r = request(app).post(`/api/${group}/upload`).set('Authorization', TOKEN).set('Content-Type', 'text/plain')
    if (cred) { r.set('x-device-credential', cred) }
    return r.send(deflatedBody({ doc }))
  }
  const stored = (doc) => written.set(`${IMPROVED}/${doc._id}`, { ...doc, _rev: '1-old' })

  beforeEach(() => {
    process.env.T_UPLOAD_TOKEN = TOKEN
    written.clear(); stores.devices.clear(); stores.group.clear(); stores.groups.clear()
    stores.groups.set(IMPROVED, { _id: IMPROVED, config: { improvedSync: { mode: 'improved', registrationMode: 'open' } } })
    stores.groups.set(LEGACY, { _id: LEGACY, config: { improvedSync: { mode: 'legacy' } } })
    for (const id of [ME, OTHER]) {
      stores.devices.set(`user-trust:${id}`, { _id: `user-trust:${id}`, type: 'user-trust', userProfileId: id, syncTrustState: 'unconfirmed' })
    }
    const hasUploadToken = require('../middleware/has-upload-token.js')
    app = express()
    app.post('/api/:groupId/upload', hasUploadToken, largeJson, largeText, require(handlerPath))
  })

  it('admits her own record with her credential', async () => {
    const res = await upload(response('r1', ME), { cred: credential() })
    expect(res.status).toBe(200)
    expect(written.has(`${IMPROVED}/r1`)).toBe(true)
  })

  it('admits her own profile with her credential', async () => {
    const res = await upload(profileDoc(ME), { cred: credential() })
    expect(res.status).toBe(200)
  })

  it('refuses the upload token alone: a legacy tablet cannot upload to an improved group', async () => {
    const res = await upload(response('r1', ME))
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('device_credential_required')
    expect(written.has(`${IMPROVED}/r1`)).toBe(false)
  })

  it('refuses an unverifiable credential', async () => {
    const res = await upload(response('r1', ME), { cred: 'not-a-token' })
    expect(res.status).toBe(403)
    expect(written.has(`${IMPROVED}/r1`)).toBe(false)
  })

  it('refuses a credential issued for another group', async () => {
    const res = await upload(response('r1', ME), { cred: credential(ME, 'group-elsewhere') })
    expect(res.status).toBe(403)
    expect(written.has(`${IMPROVED}/r1`)).toBe(false)
  })

  it('refuses a record stamped with another user', async () => {
    const res = await upload(response('r1', OTHER), { cred: credential() })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('author_not_caller')
    expect(written.has(`${IMPROVED}/r1`)).toBe(false)
  })

  it('refuses another user\'s profile', async () => {
    const res = await upload(profileDoc(OTHER), { cred: credential() })
    expect(res.status).toBe(403)
    expect(written.has(`${IMPROVED}/${OTHER}`)).toBe(false)
  })

  it('refuses a new record that names someone else as its creator', async () => {
    const res = await upload(response('r1', ME, { createdBy: OTHER }), { cred: credential() })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('created_by_not_caller')
  })

  it('admits a new record that names her as its creator', async () => {
    const res = await upload(response('r1', ME, { createdBy: ME }), { cred: credential() })
    expect(res.status).toBe(200)
  })

  it('refuses adding a creator to a stored record that has none', async () => {
    stored(response('r1', OTHER))
    const res = await upload(response('r1', ME, { createdBy: ME }), { cred: credential() })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('created_by_changed')
    expect(written.get(`${IMPROVED}/r1`).createdBy).toBeUndefined()
  })

  it('refuses changing the creator of a stored record', async () => {
    stored(response('r1', OTHER, { createdBy: OTHER }))
    const res = await upload(response('r1', ME, { createdBy: ME }), { cred: credential() })
    expect(res.status).toBe(403)
    expect(written.get(`${IMPROVED}/r1`).createdBy).toBe(OTHER)
  })

  it('admits her update of a co-teacher\'s record that relays its creator unchanged (overwrite stays)', async () => {
    stored(response('r1', OTHER, { createdBy: OTHER }))
    const res = await upload(response('r1', ME, { createdBy: OTHER }), { cred: credential() })
    expect(res.status).toBe(200)
    expect(written.get(`${IMPROVED}/r1`).items[0].inputs[0].value).toBe('a')
  })

  it('refuses an update that drops the stored creator', async () => {
    stored(response('r1', OTHER, { createdBy: OTHER }))
    const res = await upload(response('r1', ME), { cred: credential() })
    expect(res.status).toBe(403)
    expect(written.get(`${IMPROVED}/r1`).createdBy).toBe(OTHER)
  })

  it('refuses a locked device', async () => {
    written.set(`${IMPROVED}-devices/dev-1`, { _id: 'dev-1', locked: true })
    stores.devices.set('dev-1', { _id: 'dev-1', locked: true })
    const res = await upload(response('r1', ME), { cred: credential() })
    expect(res.status).toBe(423)
    expect(written.has(`${IMPROVED}/r1`)).toBe(false)
  })

  it('admits a credential sent as "Bearer <token>"', async () => {
    const res = await upload(response('r1', ME), { cred: `Bearer ${credential()}` })
    expect(res.status).toBe(200)
  })

  it('refuses a credential that names no user', async () => {
    const res = await upload(response('r1', ME), { cred: credential('') })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('device_credential_required')
    expect(written.has(`${IMPROVED}/r1`)).toBe(false)
  })

  it.each(['locked', 'blocked'])('refuses a %s user uploading her own record with her own credential', async (state) => {
    stores.devices.set(`user-trust:${ME}`, { _id: `user-trust:${ME}`, type: 'user-trust', userProfileId: ME, syncTrustState: state })
    const res = await upload(response('r1', ME), { cred: credential() })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('author_not_admitted')
    expect(written.has(`${IMPROVED}/r1`)).toBe(false)
  })

  it('admits a record with no author stamp from a credentialed tablet (owner ruling 2026-12-03)', async () => {
    const doc = { _id: 'r1', collection: 'TangyFormResponse', form: { id: 'class-registration' }, items: [{ inputs: [{ name: 'q1', value: 'a' }] }] }
    const res = await upload(doc, { cred: credential() })
    expect(res.status).toBe(200)
  })

  it('does not admit when the group settings cannot be read', async () => {
    stores.groups.get = () => { throw Object.assign(new Error('couch down'), { status: 500 }) }
    try {
      const res = await upload(response('r1', ME), { cred: credential() })
      expect(res.status).toBeGreaterThanOrEqual(500)
      expect(written.has(`${IMPROVED}/r1`)).toBe(false)
    } finally {
      delete stores.groups.get
    }
  })

  it('leaves a legacy group on the upload token alone', async () => {
    const res = await upload(response('r1', ME), { group: LEGACY })
    expect(res.status).toBe(200)
    expect(written.has(`${LEGACY}/r1`)).toBe(true)
  })
})
