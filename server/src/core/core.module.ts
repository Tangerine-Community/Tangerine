import { ModuleController } from './tangerine-modules-support/tangerine-modules-support.controller';
import { GroupDevicePublicController } from './group-device/group-device-public.controller';
import { GroupDeviceManageController } from './group-device/group-device-manage.controller';
import { Module, NestModule, MiddlewareConsumer, RequestMethod } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { GroupController } from './group/group.controller';
import { UserController } from './user/user.controller';
import { ConfigController } from './config/config.controller';
import { GroupResponsesController } from './group-responses/group-responses.controller';
import isAuthenticated = require('../middleware/is-authenticated');
import {GroupIssuesController} from "./group-issues/group-issues.controller";
import { GroupDashboardController } from './group-responses/group-dashboard.controller';
const {permit, permitOnGroupIf, permitOnGroupIfEither} = require('../middleware/permitted');

@Module({
  controllers: [
    GroupController,
    UserController,
    GroupDevicePublicController,
    GroupDeviceManageController,
    ConfigController,
    GroupResponsesController,
    GroupDashboardController,
    GroupIssuesController
  ],
  imports: [SharedModule]
})
export class CoreModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(isAuthenticated)
      .forRoutes(ConfigController)
    consumer
      .apply(isAuthenticated)
      .forRoutes(ModuleController)
    consumer
      .apply(isAuthenticated)
      .forRoutes(GroupController)
    // Bind the caller to the group in the route, not just to a session; the gate covers every
    // verb the `@All` handlers answer.
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_data'))
      .forRoutes(GroupResponsesController)
    // Run-5 #6: the dashboard reads responses too; dashboard viewers and data-access holders both see it.
    consumer
      .apply(isAuthenticated, permitOnGroupIfEither(['can_access_data', 'can_access_dashboard']))
      .forRoutes(GroupDashboardController)
    // Finding 105: same, for issues. `can_access_issues` is the permission the Issues view gates on.
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_issues'))
      .forRoutes(GroupIssuesController)
    consumer
      .apply(isAuthenticated)
      .forRoutes(UserController)
    // Gate device management on `can_access_devices`. The did-sync/register handlers here are dead
    // duplicates of GroupDevicePublicController, so a whole-controller gate breaks no live caller.
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_devices'))
      .forRoutes(GroupDeviceManageController)
    consumer
      .apply(isAuthenticated, permit(['can_create_group']))
      .forRoutes({path: 'nest/group/create', method: RequestMethod.POST});
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_administer_couchdb_server'))
      .forRoutes({path: 'nest/group/start-session', method: RequestMethod.POST});
    // The Sync Setup screen's save: it changes `config.improvedSync` only, in the group named in the URL.
    // (It replaced `update`, which wrote back the whole document -- roles included -- for anyone signed in,
    // then for this permission; see group.controller.ts.)
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_configure_sync'))
      .forRoutes({path: 'nest/group/sync/:groupId', method: RequestMethod.POST});
    // Its read: the full sync settings, entry code included. The general group read no longer carries them.
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_configure_sync'))
      .forRoutes({path: 'nest/group/sync/:groupId', method: RequestMethod.GET});
    // Release history: each buildId is the secret part of a release URL. Same gate as releasing.
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_releases'))
      .forRoutes({path: 'nest/group/releases/:groupId', method: RequestMethod.GET});
  }
}
