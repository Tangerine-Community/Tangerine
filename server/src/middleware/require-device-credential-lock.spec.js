// A device lock must be read by `requireDeviceCredential` on `/api/:groupId/sync/*`, since a token
// minted before the lock lives 24h. Admit case first: a gate refusing everybody passes every refusal test.
// The DB mock is keyed `<dbName>/<docId>`.
const express = require('express')
const request = require('supertest')

process.env.T_DEVICE_JWT_SECRET = 'test-device-secret-not-real'

let docs = {}
jest.mock('../db.js', () => jest.fn().mockImplementation((dbName) => ({
  get: (id) => Object.prototype.hasOwnProperty.call(docs, `${dbName}/${id}`)
    ? (docs[`${dbName}/${id}`] && docs[`${dbName}/${id}`].rejectWith
      ? Promise.reject(docs[`${dbName}/${id}`].rejectWith)
      : Promise.resolve(docs[`${dbName}/${id}`]))
    : Promise.reject({ status: 404, name: 'not_found' })
})))

const { issueDeviceCredential } = require('../device-credential')
const requireDeviceCredential = require('./require-device-credential.js')

const GROUP = 'group-x'
const reached = (req, res) => res.status(200).send({ reached: true })
const app = express()
app.get('/api/:groupId/sync', requireDeviceCredential, reached)
app.get('/api/:groupId/sync/manifest', requireDeviceCredential, reached)
app.all('/api/:groupId/sync/db{/*couchPath}', requireDeviceCredential, reached)

const token = issueDeviceCredential({ username: 't', userProfileId: 'u1', deviceId: 'dev1', trustState: 'trusted', groupId: GROUP }).accessToken
const bearer = `Bearer ${token}`

function setDevice (fields) {
  docs = {
    [`${GROUP}-devices/user-trust:u1`]: { _id: 'user-trust:u1', syncTrustState: 'trusted' },
    [`${GROUP}-devices/dev1`]: { _id: 'dev1', type: 'improved-device', ...fields }
  }
}

describe('requireDeviceCredential enforces the device lock', () => {
  it('ADMIT: an unlocked device reaches the manifest and the proxy', async () => {
    setDevice({ locked: false })
    for (const r of [
      request(app).get(`/api/${GROUP}/sync/manifest`),
      request(app).get(`/api/${GROUP}/sync/db/_changes`),
      request(app).post(`/api/${GROUP}/sync/db/_bulk_docs`).send({ docs: [] })
    ]) {
      const res = await r.set('Authorization', bearer)
      expect(res.status).toBe(200)
      expect(res.body.reached).toBe(true)
    }
  })

  it('ADMIT: a device with no row at all is not treated as locked', async () => {
    setDevice({})
    delete docs[`${GROUP}-devices/dev1`]
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`).set('Authorization', bearer)
    expect(res.status).toBe(200)
  })

  it.each([
    ['GET', '/sync/manifest'],
    ['GET', '/sync'],
    ['GET', '/sync/db'],
    ['GET', '/sync/db/_changes'],
    ['POST', '/sync/db/_bulk_get'],
    ['POST', '/sync/db/_bulk_docs'],
    ['PUT', '/sync/db/_local/abc']
  ])('immediate lock: %s %s answers 423 device_locked', async (method, path) => {
    setDevice({ locked: true, lock: { policy: 'immediate', scope: 'device', drained: false } })
    const res = await request(app)[method.toLowerCase()](`/api/${GROUP}${path}`).set('Authorization', bearer).send({})
    expect(res.status).toBe(423)
    expect(res.body).toEqual({ error: 'device_locked', drainAllowed: false })
  })

  describe('drainThenLock, not yet drained: push-only grace', () => {
    beforeEach(() => setDevice({ locked: true, lock: { policy: 'drainThenLock', scope: 'device', drained: false } }))

    it.each([
      ['GET', '/sync/db'],
      ['GET', '/sync/db/_local/abc'],
      ['PUT', '/sync/db/_local/abc'],
      ['POST', '/sync/db/_revs_diff'],
      ['POST', '/sync/db/_bulk_docs']
    ])('ADMIT push-shaped %s %s', async (method, path) => {
      const res = await request(app)[method.toLowerCase()](`/api/${GROUP}${path}`).set('Authorization', bearer).send({})
      expect(res.status).toBe(200)
      expect(res.body.reached).toBe(true)
    })

    it.each([
      ['GET', '/sync/manifest'],
      ['GET', '/sync'],
      ['GET', '/sync/db/_changes'],
      ['POST', '/sync/db/_bulk_get'],
      ['POST', '/sync/db/_all_docs'],
      ['GET', '/sync/db/some-doc']
    ])('refuses read-shaped %s %s with 423 and drainAllowed', async (method, path) => {
      const res = await request(app)[method.toLowerCase()](`/api/${GROUP}${path}`).set('Authorization', bearer).send({ keys: ['a'] })
      expect(res.status).toBe(423)
      expect(res.body).toEqual({ error: 'device_locked', drainAllowed: true })
    })
  })

  describe('user-scoped drainThenLock on the token user, not yet drained', () => {
    beforeEach(() => setDevice({ locked: true, lock: { policy: 'drainThenLock', scope: 'user', userProfileId: 'u1', drained: false } }))

    it('ADMIT: the locked user may still push (final drain); sync-session start refuses her', async () => {
      const res = await request(app).post(`/api/${GROUP}/sync/db/_bulk_docs`).set('Authorization', bearer).send({ docs: [] })
      expect(res.status).toBe(200)
      expect(res.body.reached).toBe(true)
    })

    it('refuses the locked user any read with 423 and drainAllowed', async () => {
      const res = await request(app).get(`/api/${GROUP}/sync/db/_changes`).set('Authorization', bearer)
      expect(res.status).toBe(423)
      expect(res.body).toEqual({ error: 'device_locked', drainAllowed: true })
    })
  })

  it('drainThenLock, already drained: even a push is refused', async () => {
    setDevice({ locked: true, lock: { policy: 'drainThenLock', scope: 'device', drained: true } })
    const res = await request(app).post(`/api/${GROUP}/sync/db/_bulk_docs`).set('Authorization', bearer).send({ docs: [] })
    expect(res.status).toBe(423)
    expect(res.body).toEqual({ error: 'device_locked', drainAllowed: false })
  })

  it('a locked device refuses without a credential check being skippable: no token is still 401', async () => {
    setDevice({ locked: true, lock: { policy: 'immediate' } })
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`)
    expect(res.status).toBe(401)
  })
})

describe('requireDeviceCredential when the device row cannot be read', () => {
  it.each([[{ status: 500, name: 'internal_server_error' }], [new Error('ETIMEDOUT')]])('fails closed with 503 device_lookup_failed (%p), never reaching the route', async (error) => {
    setDevice({})
    docs[`${GROUP}-devices/dev1`] = { rejectWith: error }
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`).set('Authorization', bearer)
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: 'device_lookup_failed' })
  })
})

describe('requireDeviceCredential when the trust record cannot be read', () => {
  it('ADMIT: a trusted user with a readable trust record reaches the route', async () => {
    setDevice({})
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`).set('Authorization', bearer)
    expect(res.status).toBe(200)
  })

  it('no trust record (404) is still 401 user_not_trusted', async () => {
    setDevice({})
    delete docs[`${GROUP}-devices/user-trust:u1`]
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`).set('Authorization', bearer)
    expect(res.status).toBe(401)
    expect(res.body.error).toBe('user_not_trusted')
  })

  it.each([[{ status: 500, name: 'internal_server_error' }], [new Error('ETIMEDOUT')]])('an unreadable trust record is 503 trust_lookup_failed (%p), not 401', async (error) => {
    setDevice({})
    docs[`${GROUP}-devices/user-trust:u1`] = { rejectWith: error }
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`).set('Authorization', bearer)
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: 'trust_lookup_failed' })
  })
})

describe('requireDeviceCredential with a pre-claim (group-less) token when the device row cannot be read', () => {
  const groupless = `Bearer ${issueDeviceCredential({ username: 't', userProfileId: 'u1', deviceId: 'dev1', trustState: 'trusted' }).accessToken}`

  it('ADMIT: the binding is readable and records issuedAt', async () => {
    setDevice({ authorizedUsers: [{ userProfileId: 'u1', issuedAt: 1 }] })
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`).set('Authorization', groupless)
    expect(res.status).toBe(200)
  })

  it('an unreadable row is 503 device_lookup_failed, not 401 credential_not_for_group', async () => {
    setDevice({})
    docs[`${GROUP}-devices/dev1`] = { rejectWith: { status: 500 } }
    const res = await request(app).get(`/api/${GROUP}/sync/manifest`).set('Authorization', groupless)
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: 'device_lookup_failed' })
  })
})

// No final drain for a locked or blocked USER (owner 2026-11-19, replacing finding 74's grace): a trust
// doc still carrying `drained`/`drainedAt` from an older server admits nothing.
describe('requireDeviceCredential: a blocked or locked user cannot push, drained stamp or not', () => {
  function setUser (trust) {
    setDevice({})
    docs[`${GROUP}-devices/user-trust:u1`] = { _id: 'user-trust:u1', ...trust }
  }
  const justGranted = () => ({ drained: true, drainedAt: Date.now() - 1000 })

  it.each(['blocked', 'locked'])('a %s user with a fresh drained stamp is refused a push (_revs_diff, _bulk_docs, checkpoint)', async (state) => {
    setUser({ syncTrustState: state, ...justGranted() })
    for (const [method, path] of [['POST', '/sync/db/_revs_diff'], ['POST', '/sync/db/_bulk_docs'], ['PUT', '/sync/db/_local/abc']]) {
      const res = await request(app)[method.toLowerCase()](`/api/${GROUP}${path}`).set('Authorization', bearer).send({})
      expect(res.status).toBe(423)
      expect(res.body.error).toBe(state === 'locked' ? 'user_locked' : 'user_blocked')
    }
  })

  it('ADMIT: a trusted user with the same stamp pushes', async () => {
    setUser({ syncTrustState: 'trusted', ...justGranted() })
    const res = await request(app).post(`/api/${GROUP}/sync/db/_bulk_docs`).set('Authorization', bearer).send({ docs: [] })
    expect(res.status).toBe(200)
    expect(res.body.reached).toBe(true)
  })
})
