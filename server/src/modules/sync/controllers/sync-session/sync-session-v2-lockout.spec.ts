/**
 * Per-user lockout at the sync session (v2): a locked/blocked user is forced off at once, and
 * `x-final-drain` grants nothing. Drives private enforceImprovedAccess() with mock services.
 */
jest.mock('../../../../device-credential', () => ({
  verifyDeviceAccessToken: jest.fn(() => ({ userProfileId: 'p1' }))
}))

import { HttpException } from '@nestjs/common'
import { SyncSessionv2Controller } from './sync-session-v2.controller'

const GROUP = 'group-test'

function makeController(trustDoc: any) {
  const puts: any[] = []
  const devicesDb = {
    get: async (id: string) => {
      if (id.startsWith('user-trust:')) {
        if (!trustDoc) { const e: any = new Error('missing'); e.status = 404; throw e }
        return trustDoc
      }
      const e: any = new Error('missing'); e.status = 404; throw e
    },
    put: async (d: any) => { puts.push(d); return { ok: true } },
  }
  const dbService: any = { instantiate: (_name: string) => devicesDb }
  const groupDeviceService: any = { read: async () => ({ _id: 'dev-1', deviceId: 'dev-1' }) }
  const syncSessionService: any = {}
  const controller = new SyncSessionv2Controller(syncSessionService, groupDeviceService, dbService)
  return { controller, puts }
}

// Minimal express-ish req: a Bearer (so the credential gate runs) + optional x-final-drain.
function req(headers: Record<string, string> = {}) {
  const h = { authorization: 'Bearer tok', ...headers }
  return { header: (name: string) => h[name.toLowerCase()] ?? h[name] } as any
}

function trust(state: string, drained = false) {
  return { _id: 'user-trust:p1', type: 'user-trust', userProfileId: 'p1', syncTrustState: state, drained }
}

async function run(controller: any, r: any) {
  try {
    const out = await controller.enforceImprovedAccess(GROUP, 'dev-1', r)
    return { ok: true, out }
  } catch (e) {
    if (e instanceof HttpException) return { ok: false, status: e.getStatus(), body: e.getResponse() }
    throw e
  }
}

describe('SyncSessionv2 enforceImprovedAccess — per-user lockout', () => {
  it('BLOCKED → 423 user_blocked, no drain, wipe:true', async () => {
    const { controller } = makeController(trust('blocked'))
    const res = await run(controller, req())
    expect(res.status).toBe(423)
    expect(res.body).toEqual({ error: 'user_blocked', drainAllowed: false, wipe: true })
  })

  it('LOCKED → 423 user_locked, no drain, wipe:false', async () => {
    const { controller } = makeController(trust('locked'))
    const res = await run(controller, req())
    expect(res.status).toBe(423)
    expect(res.body).toEqual({ error: 'user_locked', drainAllowed: false, wipe: false })
  })

  it.each([['blocked'], ['locked']])('%s + x-final-drain → still 423, no session, trust doc not written', async (state) => {
    const { controller, puts } = makeController(trust(state))
    const res = await run(controller, req({ 'x-final-drain': 'true' }))
    expect(res.status).toBe(423)
    expect((res.body as any).drainAllowed).toBe(false)
    expect(puts.length).toBe(0)
  })

  it('REGRESSION: trusted user proceeds (payload returned, no throw)', async () => {
    const { controller } = makeController(trust('trusted'))
    const res = await run(controller, req())
    expect(res.ok).toBe(true)
    expect(res.out).toEqual({ userProfileId: 'p1' })
  })

  it('REGRESSION: unconfirmed is refused as upload-only (401), NOT a lockout 423', async () => {
    const { controller } = makeController(trust('unconfirmed'))
    const res = await run(controller, req())
    expect(res.status).toBe(401)
    expect((res.body as any).error).toBe('user_not_trusted')
  })
})
