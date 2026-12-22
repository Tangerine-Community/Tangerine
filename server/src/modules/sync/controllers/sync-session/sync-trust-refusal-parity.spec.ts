/**
 * The two per-request trust gates -- the Express sync proxy gate and the Nest sync-session start -- give the
 * same answer for the same trust document: one refusal per state, and both admit a trusted user.
 */
let trustDocs: any = {}
let storeDown = false
jest.mock('../../../../db.js', () => jest.fn().mockImplementation((dbName: string) => ({
  get: (id: string) => storeDown ? Promise.reject({ status: 500 }) : Object.prototype.hasOwnProperty.call(trustDocs, `${dbName}/${id}`)
    ? Promise.resolve(trustDocs[`${dbName}/${id}`])
    : Promise.reject({ status: 404 })
})))
jest.mock('../../../../device-credential', () => ({
  ...jest.requireActual('../../../../device-credential'),
  verifyDeviceAccessToken: jest.fn(() => ({ userProfileId: 'p1', groupId: 'group-test' })),
  credentialIsForGroup: jest.fn(() => true)
}))

import { HttpException } from '@nestjs/common'
import { SyncSessionv2Controller } from './sync-session-v2.controller'
const requireDeviceCredential = require('../../../../middleware/require-device-credential.js')

const GROUP = 'group-test'
const KEY = `${GROUP}-devices/user-trust:p1`

async function nestAnswer() {
  const devicesDb = { get: (id: string) => (require('../../../../db.js') as any)(`${GROUP}-devices`).get(id) }
  const controller: any = new SyncSessionv2Controller({} as any, { read: async () => ({ _id: 'dev-1' }) } as any, { instantiate: () => devicesDb } as any)
  const req: any = { header: (n: string) => (n.toLowerCase() === 'authorization' ? 'Bearer tok' : undefined) }
  try {
    await controller.enforceImprovedAccess(GROUP, 'dev-1', req)
    return { admitted: true }
  } catch (e) {
    if (e instanceof HttpException) { return { status: e.getStatus(), body: e.getResponse() } }
    throw e
  }
}

async function expressAnswer() {
  let admitted = false
  const res: any = { statusCode: 200, body: null }
  res.status = (c: number) => { res.statusCode = c; return res }
  res.send = (b: any) => { res.body = b; return res }
  const req: any = {
    params: { groupId: GROUP }, query: {}, path: '/api/group-test/sync/manifest',
    headers: { authorization: 'Bearer tok' }, header (n: string) { return this.headers[n.toLowerCase()] }
  }
  await requireDeviceCredential(req, res, () => { admitted = true })
  return admitted ? { admitted: true } : { status: res.statusCode, body: res.body }
}

const NOT_TRUSTED = { status: 401, body: { error: 'user_not_trusted', trustState: 'unconfirmed' } }
const CASES: Array<[string, any, any]> = [
  ['no trust record', undefined, NOT_TRUSTED],
  ['unconfirmed', { syncTrustState: 'unconfirmed' }, NOT_TRUSTED],
  ['an unknown state', { syncTrustState: 'admin' }, NOT_TRUSTED],
  ['locked', { syncTrustState: 'locked' }, { status: 423, body: { error: 'user_locked', drainAllowed: false, wipe: false } }],
  ['blocked', { syncTrustState: 'blocked' }, { status: 423, body: { error: 'user_blocked', drainAllowed: false, wipe: true } }],
  ['trusted (ADMIT)', { syncTrustState: 'trusted' }, { admitted: true }]
]

describe('trust refusal parity: Express sync gate and Nest sync-session start', () => {
  for (const [name, doc, expected] of CASES) {
    it(`${name}: both answer ${JSON.stringify(expected)}`, async () => {
      trustDocs = doc ? { [KEY]: { _id: 'user-trust:p1', ...doc } } : {}
      expect(await expressAnswer()).toEqual(expected)
      expect(await nestAnswer()).toEqual(expected)
    })
  }

  it('an unreadable trust store is 503 trust_lookup_failed at both, never a refusal that looks like a decision', async () => {
    trustDocs = {}
    storeDown = true
    const express = await expressAnswer()
    const nest = await nestAnswer()
    storeDown = false
    expect(express).toEqual({ status: 503, body: { error: 'trust_lookup_failed' } })
    expect(nest).toEqual({ status: 503, body: { error: 'trust_lookup_failed' } })
  })
})

describe('Nest sync-session start: a user-scoped device lock', () => {
  it('refuses the locked user on the final-drain request the device gate lets through', async () => {
    trustDocs = { [KEY]: { _id: 'user-trust:p1', syncTrustState: 'trusted' } }
    const device = { _id: 'dev-1', locked: true, lock: { policy: 'drainThenLock', drained: false, scope: 'user', userProfileId: 'p1' } }
    const devicesDb = { get: (id: string) => (require('../../../../db.js') as any)(`${GROUP}-devices`).get(id) }
    const controller: any = new SyncSessionv2Controller({} as any, { read: async () => device } as any, { instantiate: () => devicesDb } as any)
    const headers: any = { authorization: 'Bearer tok', 'x-final-drain': 'true' }
    const req: any = { header: (n: string) => headers[n.toLowerCase()] }
    await expect(controller.enforceImprovedAccess(GROUP, 'dev-1', req)).rejects.toMatchObject({ status: 423 })
  })
})
