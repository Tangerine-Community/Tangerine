/**
 * The legacy (no Bearer) branch of sync-session-v2 `start` must refuse with a status, not answer 200 with an empty body.
 */
jest.mock('../../../../device-credential', () => ({ verifyDeviceAccessToken: jest.fn() }))
jest.mock('../../../../reconcile-on-sync', () => ({ onSyncSession: jest.fn() }))

import { HttpException } from '@nestjs/common'
import { SyncSessionv2Controller } from './sync-session-v2.controller'

const INFO = { syncSessionUrl: 'https://u:p@host/db/group-test', deviceSyncLocations: [] }

function makeController(tokenDoesMatch: () => Promise<boolean>) {
  const groupDeviceService: any = { read: async () => ({ _id: 'dev-1' }), tokenDoesMatch }
  const syncSessionService: any = { start: jest.fn(async () => INFO) }
  const controller = new SyncSessionv2Controller(syncSessionService, groupDeviceService, {} as any)
  return { controller, syncSessionService }
}

// No Authorization header: the legacy device-token path.
const noBearer = { header: (_name: string) => undefined } as any

describe('SyncSessionv2 start — legacy device-token branch', () => {
  it('admits a matching device token and returns the session', async () => {
    const { controller } = makeController(async () => true)
    await expect(controller.start('group-test', 'dev-1', 'good-token', noBearer)).resolves.toEqual(INFO)
  })

  it('refuses a wrong device token with 401 instead of an empty 200', async () => {
    const { controller, syncSessionService } = makeController(async () => false)
    const err = await controller.start('group-test', 'dev-1', 'improved', noBearer).catch(e => e)
    expect(err).toBeInstanceOf(HttpException)
    expect(err.getStatus()).toBe(401)
    expect(syncSessionService.start).not.toHaveBeenCalled()
  })

  it('fails loudly when the token check itself throws, instead of an empty 200', async () => {
    const { controller } = makeController(async () => { throw new Error('couch down') })
    await expect(controller.start('group-test', 'dev-1', 'good-token', noBearer)).rejects.toBeTruthy()
  })
})
