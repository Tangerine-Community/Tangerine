import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { CoreModule } from './core/core.module';
import { SharedModule } from './shared/shared.module';
import { SyncModule } from './modules/sync/sync.module';

@Module({
  imports: [
    CoreModule,
    SharedModule,
    SyncModule,
    // SyncCustomModule is deliberately not mounted: it wrote any body into the group database with the
    // admin credential, with no author gate, trust-stamp rule or doc-id check. Do not re-mount without
    // fixing those first.
    HttpModule
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {
  constructor(appService: AppService) {
    appService.start()
  }
}
