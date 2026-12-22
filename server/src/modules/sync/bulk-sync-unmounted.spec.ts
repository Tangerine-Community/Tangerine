/**
 * GET /bulk-sync/start and /bulk-sync/getDbDump must stay unmounted: /start minted a whole-group
 * CouchDB account behind a bare token match, and nothing calls either route.
 */
import 'reflect-metadata'
import { SyncModule } from './sync.module'
import { BulkSyncController } from './controllers/bulk-sync/bulk-sync.controller'
import { SyncSessionv2Controller } from './controllers/sync-session/sync-session-v2.controller'

describe('SyncModule controllers', () => {
  const controllers = Reflect.getMetadata('controllers', SyncModule) || []

  it('does not mount BulkSyncController', () => {
    expect(controllers).not.toContain(BulkSyncController)
  })

  it('still mounts sync-session-v2, which SP1 devices use', () => {
    expect(controllers).toContain(SyncSessionv2Controller)
  })
})
