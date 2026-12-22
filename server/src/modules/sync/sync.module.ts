import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { SharedModule } from '../../shared/shared.module';
import { SyncSessionService } from './services/sync-session/sync-session.service';
import {BulkSyncService} from "./services/bulk-sync/bulk-sync.service";
import { SyncSessionv2Service } from './services/sync-session/sync-session-v2.service';
import { SyncSessionv2Controller } from './controllers/sync-session/sync-session-v2.controller';

@Module({
  imports: [ SharedModule, HttpModule ],
  exports: [ SyncSessionService, SyncSessionv2Service, BulkSyncService ],
  providers: [ SyncSessionService, SyncSessionv2Service, BulkSyncService ],
  // BulkSyncController is deliberately not mounted: it had no lock, trust or location checks and minted
  // a CouchDB account reading the whole group database. Re-mount only with P2P / SP2, with those checks.
  controllers: [ SyncSessionv2Controller ]
})
export class SyncModule {}
