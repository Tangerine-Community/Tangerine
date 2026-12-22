import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { Component, OnInit } from '@angular/core';
import { ServerConfigService } from 'src/app/shared/_services/server-config.service';
import { AppConfigService } from 'src/app/shared/_services/app-config.service';
import { GroupsService } from '../services/groups.service';

/**
 * Configure sync hub: Sync Setup, Form Sync and Improved Devices cards.
 * The last two show only for improved/protocol-2 groups.
 */
@Component({
  standalone: false,
  selector: 'app-group-sync-hub',
  templateUrl: './group-sync-hub.component.html',
  styleUrls: ['./group-sync-hub.component.css']
})
export class GroupSyncHubComponent implements OnInit {

  ready = false
  title = _TRANSLATE('Sync')
  breadcrumbs: Array<Breadcrumb> = []
  groupId: string
  syncProtocol2Enabled = false
  improvedEnabled = false

  constructor(
    private serverConfig: ServerConfigService,
    private appConfigService: AppConfigService,
    private groupsService: GroupsService
  ) { }

  async ngOnInit() {
    this.groupId = window.location.hash.split('/')[2]
    this.breadcrumbs = [ <Breadcrumb>{ label: this.title, url: 'sync' } ]
    const config = await this.serverConfig.getServerConfig()
    this.syncProtocol2Enabled = !!(config.enabledModules.find(module => module === 'sync-protocol-2'))
    // Same two-source improved detection as group-configure: the group doc's improvedSync.mode
    // OR the client app-config's syncCompatibilityMode.
    let improvedFromGroupDoc = false
    let improvedFromAppConfig = false
    try {
      const group: any = await this.groupsService.getGroupInfo(this.groupId)
      improvedFromGroupDoc = !!(group && group.config && group.config.improvedSync && group.config.improvedSync.mode === 'improved')
    } catch (e) { improvedFromGroupDoc = false }
    try {
      const appConfig: any = await this.appConfigService.getAppConfig(this.groupId)
      improvedFromAppConfig = !!(appConfig && appConfig.syncCompatibilityMode === 'improved')
    } catch (e) { improvedFromAppConfig = false }
    this.improvedEnabled = improvedFromGroupDoc || improvedFromAppConfig
    this.ready = true
  }

}
