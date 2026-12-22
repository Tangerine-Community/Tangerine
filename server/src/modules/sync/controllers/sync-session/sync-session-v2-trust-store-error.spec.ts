/**
 * The sync-session trust gate reads the server-only store (`user-trust:<id>` in `{groupId}-devices`); the client-writable profile is a
 * fallback only on a 404. A store that cannot be read must refuse, or a locked user whose profile says `trusted` gets through.
 */
jest.mock('../../../../device-credential', () => ({
  verifyDeviceAccessToken: jest.fn(() => ({ userProfileId: 'p1' }))
}))

import { HttpException } from '@nestjs/common'
import { SyncSessionv2Controller } from './sync-session-v2.controller'

const GROUP = 'group-test'

// storeRead: what `{GROUP}-devices`.get('user-trust:p1') does. The profile always claims trusted.
function makeController(storeRead: () => Promise<any>) {
  const dbs: Record<string, any> = {
    [`${GROUP}-devices`]: {
      get: async (id: string) => {
        if (id === 'user-trust:p1') return storeRead()
        const e: any = new Error('missing'); e.status = 404; throw e
      },
      put: async () => ({ ok: true }),
    },
    [GROUP]: {
      get: async (id: string) => {
        if (id === 'p1') return { _id: 'p1', syncTrustState: 'trusted' }
        const e: any = new Error('missing'); e.status = 404; throw e
      },
    },
  }
  const dbService: any = { instantiate: (name: string) => dbs[name] }
  const groupDeviceService: any = { read: async () => ({ _id: 'dev-1', deviceId: 'dev-1' }) }
  return new SyncSessionv2Controller({} as any, groupDeviceService, dbService)
}

function req() {
  const h: Record<string, string> = { authorization: 'Bearer tok' }
  return { header: (name: string) => h[name.toLowerCase()] } as any
}

async function run(controller: any) {
  try {
    return { ok: true, out: await controller.enforceImprovedAccess(GROUP, 'dev-1', req()) }
  } catch (e) {
    if (e instanceof HttpException) return { ok: false, status: e.getStatus(), body: e.getResponse() as any }
    throw e
  }
}

const fail = (status: number) => async () => { const e: any = new Error('couch'); e.status = status; throw e }

describe('SyncSessionv2 trust gate — trust store read errors', () => {
  it('store read fails (500) with a trusted profile → refused, never admitted', async () => {
    const r = await run(makeController(fail(500)))
    expect(r.ok).toBe(false)
    expect(r.status).toBe(503)
    expect(r.body.error).toBe('trust_lookup_failed')
  })

  it('store read times out (no status) with a trusted profile → refused', async () => {
    const r = await run(makeController(async () => { throw new Error('ETIMEDOUT') }))
    expect(r.ok).toBe(false)
    expect(r.status).toBe(503)
  })

  it('store has no record (404) and the profile says trusted → not admitted: trust is read only from the store', async () => {
    const r = await run(makeController(fail(404)))
    expect(r.ok).toBe(false)
  })

  it('ADMIT: store says trusted → admitted', async () => {
    const r = await run(makeController(async () => ({ _id: 'user-trust:p1', syncTrustState: 'trusted' })))
    expect(r.ok).toBe(true)
  })

  it('store says locked, profile says trusted → 423, the store wins', async () => {
    const r = await run(makeController(async () => ({ _id: 'user-trust:p1', syncTrustState: 'locked' })))
    expect(r.status).toBe(423)
  })
})
