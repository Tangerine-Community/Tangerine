/**
 * The sync session hands the tablet its user's `accessRevision` (on the server-only `user-trust:<id>` doc, bumped by the access reconcilers).
 * The tablet re-onboards when it moves: upload first, rebuild only after a clean upload.
 */
jest.mock('../../../../device-credential', () => ({
  verifyDeviceAccessToken: jest.fn(() => ({ userProfileId: 'p1' }))
}))
jest.mock('../../../../reconcile-on-sync', () => ({ onSyncSession: jest.fn() }))

import { SyncSessionv2Controller } from './sync-session-v2.controller'

function makeController(trustDoc: any) {
  const devicesDb = {
    get: async (id: string) => {
      if (id === 'user-trust:p1' && trustDoc) return trustDoc
      const e: any = new Error('missing'); e.status = 404; throw e
    },
    put: async () => ({ ok: true }),
  }
  const dbService: any = { instantiate: () => devicesDb }
  const groupDeviceService: any = { read: async () => ({ _id: 'dev-1' }), tokenDoesMatch: async () => true }
  const syncSessionService: any = { start: async () => ({ deviceSyncLocations: [] }) }
  return new SyncSessionv2Controller(syncSessionService, groupDeviceService, dbService)
}
const bearer = { header: (name: string) => (name.toLowerCase() === 'authorization' ? 'Bearer tok' : undefined) } as any
const legacy = { header: () => undefined } as any
const trusted = (over: any = {}) => ({ _id: 'user-trust:p1', syncTrustState: 'trusted', ...over })

describe('sync-session-v2 start carries accessRevision', () => {
  it('returns the counter stored on the user\'s trust document', async () => {
    const info: any = await makeController(trusted({ accessRevision: 4 })).start('g', 'dev-1', 'tok', bearer)
    expect(info.accessRevision).toBe(4)
  })

  it('a teacher never bumped reads 0, so a later bump is a change the tablet can see', async () => {
    const info: any = await makeController(trusted()).start('g', 'dev-1', 'tok', bearer)
    expect(info.accessRevision).toBe(0)
  })

  it('ADMIT: the legacy device path is unchanged -- no per-user counter', async () => {
    const info: any = await makeController(trusted({ accessRevision: 4 })).start('g', 'dev-1', 'tok', legacy)
    expect(info).toEqual({ deviceSyncLocations: [] })
  })
})
