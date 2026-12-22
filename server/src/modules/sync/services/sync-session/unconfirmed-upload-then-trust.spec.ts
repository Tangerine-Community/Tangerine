/**
 * An unconfirmed user's record reaches the server through `/upload` without `createdBy`; once the user is trusted, the
 * next sync session stamps it. Joins the real upload route, the real `unstampedResponsesByUserProfileId` map and the
 * real `SyncSessionv2Service` over one shared store.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('../../../../routes/log-upload.js', () => jest.fn())
jest.mock('../../../../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../../../../device-credential', () => ({
  credentialIsForGroup: jest.requireActual('../../../../device-credential').credentialIsForGroup,
  issueDeviceCredential: () => ({}),
  refreshDeviceAccessToken: () => ({}),
  verifyDeviceRefreshToken: () => null,
  verifyDeviceAccessToken: (token: string) => {
    const parts = String(token || '').split(':')
    return parts.length === 4 && parts[0] === 'access' ? { deviceId: parts[1], userProfileId: parts[2], groupId: parts[3] } : null
  }
}))
jest.mock('../../../../routes/group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({ hasActiveAccount: true, optedOut: false }),
  verifyAccountPassword: async () => ({ ok: false }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u: string) => String(u || '').toLowerCase()
}))

var mockStores: { group: Map<string, any>, devices: Map<string, any>, groups: Map<string, any> }
const storeFor = (name: string) => name.endsWith('-devices') ? mockStores.devices : (name === 'groups' ? mockStores.groups : mockStores.group)
const missing = () => Object.assign(new Error('missing'), { status: 404 })

jest.mock('pouchdb', () => {
  const F: any = function (url: string) {
    const name = String(url).split('/').pop()
    return {
      async get (id: string) { const s = storeFor(name); if (!s.has(id)) { throw missing() } return s.get(id) },
      async put (doc: any) { storeFor(name).set(doc._id, doc); return { ok: true } },
      async allDocs () { return { rows: Array.from(storeFor(name).values()).map((doc: any) => ({ id: doc._id, doc })) } },
      async query () { return { rows: [] } }
    }
  }
  F.defaults = () => F
  return F
})
jest.mock('../../../../db.js', () => function DB (name: string) {
  return {
    get: async (id: string) => { const s = storeFor(name); if (!s.has(id)) { throw missing() } return s.get(id) },
    put: async (doc: any) => { storeFor(name).set(doc._id, { ...doc, _rev: '1-x' }); return { ok: true, id: doc._id } }
  }
})

import { SyncSessionv2Service } from './sync-session-v2.service'
const express = require('express')
const request = require('supertest')
const pako = require('pako')
const views = require('../../../../group-views.js')
const { largeJson, largeText } = require('../../../../security/body-limits.js')

const TOKEN = 'upload-token-for-this-suite'
const GROUP = 'group-chain'
const ME = 'p-me'
const OTHER = 'p-other'

/** The view as CouchDB runs it: the map's source over every stored doc. */
function queryView (viewName: string, opts: any) {
  const rows: any[] = []
  let current: any
  const map = new Function('emit', `return (${views[viewName].toString()})`)((key: any) => rows.push({ key, id: current._id, doc: current }))
  for (const doc of mockStores.group.values()) { current = doc; map(doc) }
  const hits = rows.filter(r => r.key === opts.key)
  return { rows: opts.limit ? hits.slice(0, opts.limit) : hits }
}

function sessionService () {
  const groupDb: any = {
    get: async (id: string) => { if (!mockStores.group.has(id)) { throw missing() } return mockStores.group.get(id) },
    query: async (viewName: string, opts: any) => queryView(viewName, opts),
    bulkDocs: async (docs: any[]) => docs.map(d => { mockStores.group.set(d._id, d); return { ok: true, id: d._id } })
  }
  const dbService: any = { instantiate: (name: string) => name === GROUP ? groupDb : { get: async () => { throw missing() } } }
  return new SyncSessionv2Service(<any>{}, dbService, <any>{}, <any>{}, <any>{ read: async () => ({ syncLocations: [] }) }, <any>{})
}

const record = (id: string, by: string) => ({
  _id: id,
  collection: 'TangyFormResponse',
  form: { id: 'example' },
  items: [{ inputs: [{ name: 'q1', value: 'a' }, { name: 'userProfileId', value: by }] }]
})
const trust = (id: string, state: string) => mockStores.devices.set(`user-trust:${id}`, { _id: `user-trust:${id}`, type: 'user-trust', userProfileId: id, syncTrustState: state })

describe('unconfirmed upload, then trust: the next session stamps createdBy', () => {
  let app: any
  const upload = (doc: any, by: string) => request(app).post(`/api/${GROUP}/upload`)
    .set('Authorization', TOKEN).set('Content-Type', 'text/plain')
    .set('x-device-credential', `access:dev-1:${by}:${GROUP}`)
    .send(Buffer.from(pako.deflate(JSON.stringify({ doc }))).toString('latin1'))

  beforeEach(() => {
    process.env.T_UPLOAD_TOKEN = TOKEN
    mockStores = { group: new Map(), devices: new Map(), groups: new Map() }
    mockStores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { mode: 'improved', registrationMode: 'open' } } })
    trust(ME, 'unconfirmed')
    trust(OTHER, 'unconfirmed')
    app = express()
    app.post('/api/:groupId/upload', require('../../../../middleware/has-upload-token.js'), largeJson, largeText, require('../../../../routes/group-upload.js'))
  })

  it('the unconfirmed upload is stored without createdBy', async () => {
    const res = await upload(record('r1', ME), ME)
    expect(res.status).toBe(200)
    expect(mockStores.group.get('r1').createdBy).toBeUndefined()
  })

  it('ADMIT: after trust, the session stamps her record with her profile id', async () => {
    expect((await upload(record('r1', ME), ME)).status).toBe(200)
    trust(ME, 'trusted')
    await sessionService().start(GROUP, 'dev-1', ME)
    expect(mockStores.group.get('r1').createdBy).toBe(ME)
  })

  it('her session never stamps another user\'s unstamped record', async () => {
    expect((await upload(record('r1', ME), ME)).status).toBe(200)
    expect((await upload(record('r2', OTHER), OTHER)).status).toBe(200)
    trust(ME, 'trusted')
    await sessionService().start(GROUP, 'dev-1', ME)
    expect(mockStores.group.get('r1').createdBy).toBe(ME)
    expect(mockStores.group.get('r2').createdBy).toBeUndefined()
  })
})
