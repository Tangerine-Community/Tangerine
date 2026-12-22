/**
 * In an improved-sync group a media upload carries the user's own device credential (`x-device-credential`): valid, issued
 * for this group, on an unlocked tablet, for a user not locked or blocked (a closed group admits trusted users only).
 * Legacy groups keep the device token or upload token alone. Mounted as express-app.js mounts it.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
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

jest.mock('../db.js', () => function DB (name) {
  return {
    get: async (id) => {
      const store = name.endsWith('-devices') ? stores.devices : stores.group
      if (!store.has(id)) { throw Object.assign(new Error('missing'), { status: 404 }) }
      return store.get(id)
    }
  }
})

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const express = require('express')
const request = require('supertest')
const { limitedUpload } = require('../security/body-limits.js')
const { requireMediaCredential } = require('./upload-author-gate.js')
const handler = require('./group-client-upload.js')

const CONTENT_ROOT = path.resolve('/tangerine/client/content/groups')
const IMPROVED = 'group-imp'
const LEGACY = 'group-leg'
const ME = 'p-me'
const body = Buffer.from('dummy media bytes')
const md5 = buf => crypto.createHash('md5').update(buf).digest('hex')
const credential = (userProfileId = ME, groupId = IMPROVED, deviceId = 'dev-1') => `access:${deviceId}:${userProfileId}:${groupId}`

let tmpDir, contentDir

function redirect (p) {
  const resolved = path.resolve(String(p))
  return resolved.startsWith(CONTENT_ROOT) ? path.join(contentDir, resolved.slice(CONTENT_ROOT.length)) : p
}

const trust = (state, id = ME) => stores.devices.set(`user-trust:${id}`, { _id: `user-trust:${id}`, type: 'user-trust', userProfileId: id, syncTrustState: state })

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-cred-tmp-'))
  contentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-cred-content-'))
  const real = { mkdir: fs.promises.mkdir, rename: fs.promises.rename, copyFile: fs.promises.copyFile }
  jest.spyOn(fs.promises, 'mkdir').mockImplementation((p, o) => real.mkdir(redirect(p), o))
  jest.spyOn(fs.promises, 'rename').mockImplementation((a, b) => real.rename(a, redirect(b)))
  jest.spyOn(fs.promises, 'copyFile').mockImplementation((a, b) => real.copyFile(a, redirect(b)))
  stores.devices.clear(); stores.group.clear(); stores.groups.clear()
  stores.groups.set(IMPROVED, { _id: IMPROVED, config: { improvedSync: { mode: 'improved', registrationMode: 'open' } } })
  stores.groups.set(LEGACY, { _id: LEGACY, config: { improvedSync: { mode: 'legacy' } } })
  trust('unconfirmed')
})

afterEach(() => {
  jest.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(contentDir, { recursive: true, force: true })
})

function send (group, cred) {
  const app = express()
  app.use('/app/:group/client-media-upload', (req, res, next) => next(), requireMediaCredential, limitedUpload(tmpDir).any(), handler)
  const r = request(app).post(`/app/${group}/client-media-upload`)
  if (cred) { r.set('x-device-credential', cred) }
  return r.field('md5', md5(body)).attach('media', body, 'photo.jpg')
}
const storedIn = (group) => fs.existsSync(path.join(contentDir, group, 'client-uploads', 'photo.jpg'))

describe('media upload bound to the device credential', () => {
  it('admits an unconfirmed user of an open group with her credential', async () => {
    const res = await send(IMPROVED, credential())
    expect(res.status).toBe(200)
    expect(storedIn(IMPROVED)).toBe(true)
  })

  it('refuses the device or upload token alone in an improved group', async () => {
    const res = await send(IMPROVED)
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('device_credential_required')
    expect(storedIn(IMPROVED)).toBe(false)
  })

  it('refuses a credential issued for another group', async () => {
    const res = await send(IMPROVED, credential(ME, 'group-elsewhere'))
    expect(res.status).toBe(403)
    expect(storedIn(IMPROVED)).toBe(false)
  })

  it('refuses a locked tablet', async () => {
    stores.devices.set('dev-1', { _id: 'dev-1', locked: true })
    const res = await send(IMPROVED, credential())
    expect(res.status).toBe(423)
    expect(storedIn(IMPROVED)).toBe(false)
  })

  it.each(['locked', 'blocked'])('refuses a %s user', async (state) => {
    trust(state)
    const res = await send(IMPROVED, credential())
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('user_not_admitted')
    expect(storedIn(IMPROVED)).toBe(false)
  })

  it('refuses an unconfirmed user of a closed group', async () => {
    stores.groups.set(IMPROVED, { _id: IMPROVED, config: { improvedSync: { mode: 'improved', registrationMode: 'closed', entryCode: 'X1' } } })
    const res = await send(IMPROVED, credential())
    expect(res.status).toBe(403)
    expect(storedIn(IMPROVED)).toBe(false)
  })

  it('admits a trusted user of a closed group', async () => {
    stores.groups.set(IMPROVED, { _id: IMPROVED, config: { improvedSync: { mode: 'improved', registrationMode: 'closed', entryCode: 'X1' } } })
    trust('trusted')
    const res = await send(IMPROVED, credential())
    expect(res.status).toBe(200)
  })

  it('refuses an unverifiable credential', async () => {
    const res = await send(IMPROVED, 'not-a-credential')
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('device_credential_required')
    expect(storedIn(IMPROVED)).toBe(false)
  })

  it('admits a credential sent as "Bearer <token>"', async () => {
    const res = await send(IMPROVED, `Bearer ${credential()}`)
    expect(res.status).toBe(200)
    expect(storedIn(IMPROVED)).toBe(true)
  })

  it('admits a tablet with no device row: there is nothing to lock (owner ruling 2026-12-03)', async () => {
    expect(stores.devices.has('dev-1')).toBe(false)
    const res = await send(IMPROVED, credential())
    expect(res.status).toBe(200)
  })

  it('refuses, and stores nothing, when the group settings cannot be read', async () => {
    stores.groups.get = () => { throw Object.assign(new Error('couch down'), { status: 500 }) }
    try {
      const res = await send(IMPROVED, credential())
      expect(res.status).toBe(500)
      expect(res.body.error).toBe('media_credential_check_failed')
      expect(storedIn(IMPROVED)).toBe(false)
    } finally {
      delete stores.groups.get
    }
  })

  it('express-app.js runs the credential check before the multipart parser on the real mount', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    const mount = source.split('\n').find(line => line.includes("'/app/:group/client-media-upload'"))
    expect(mount).toBeDefined()
    const gate = mount.indexOf('requireMediaCredential')
    expect(gate).toBeGreaterThan(mount.indexOf('hasDeviceOrUploadToken'))
    expect(gate).toBeLessThan(mount.indexOf('upload.any()'))
  })

  it('leaves a legacy group on the device or upload token alone', async () => {
    const res = await send(LEGACY)
    expect(res.status).toBe(200)
    expect(storedIn(LEGACY)).toBe(true)
  })

  it('leaves no temp file behind a refusal', async () => {
    await send(IMPROVED)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })
})
