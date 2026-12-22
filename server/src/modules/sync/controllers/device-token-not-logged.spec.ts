/**
 * A device token is a live credential: it arrives as a URL path parameter on sync-session-v2/start and
 * the bulk-sync routes, and anyone holding it can sync as that device. The error branch of all three
 * handlers wrote it into the error log. The log line keeps groupId and deviceId and drops the token.
 */
const logged: string[] = []
jest.mock('tangy-log', () => ({ log: { error: (m: string) => logged.push(String(m)), info () {}, warn () {}, debug () {} } }))
jest.mock('../../../device-credential', () => ({ verifyDeviceAccessToken: jest.fn() }))
jest.mock('../../../reconcile-on-sync', () => ({ onSyncSession: jest.fn() }))

import { SyncSessionv2Controller } from './sync-session/sync-session-v2.controller'
import { BulkSyncController } from './bulk-sync/bulk-sync.controller'

const TOKEN = 'secret-device-token-123'
const noBearer = { header: (_name: string) => undefined } as any
const throwingDevices: any = { read: async () => ({ _id: 'dev-1' }), tokenDoesMatch: async () => { throw new Error('couch down') } }

let consoleSpy: jest.SpyInstance
beforeEach(() => {
  logged.length = 0
  consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => consoleSpy.mockRestore())

const expectRedacted = () => {
  expect(logged.length).toBe(1)
  expect(logged[0]).toContain('group-test')
  expect(logged[0]).toContain('dev-1')
  expect(logged[0]).not.toContain(TOKEN)
}

describe('device token never reaches the error log', () => {
  it('sync-session-v2 start', async () => {
    const controller = new SyncSessionv2Controller({ start: jest.fn() } as any, throwingDevices, {} as any)
    await controller.start('group-test', 'dev-1', TOKEN, noBearer).catch(() => undefined)
    expectRedacted()
  })

  it('bulk-sync start', async () => {
    const controller = new BulkSyncController({ start: jest.fn() } as any, throwingDevices, {} as any)
    await controller.start('group-test', 'dev-1', TOKEN)
    expectRedacted()
  })

  it('bulk-sync getDbDump', async () => {
    const controller = new BulkSyncController({ start: jest.fn() } as any, throwingDevices, {} as any)
    await controller.getDbDump('group-test', 'dev-1', TOKEN, 'loc-1')
    expectRedacted()
  })
})
