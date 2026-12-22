import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { Component, OnInit } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { ServerConfigService } from 'src/app/shared/_services/server-config.service';
import { AppConfigService } from 'src/app/shared/_services/app-config.service';
import { GroupsService } from '../services/groups.service';
import { moduleSectionsFor } from '../module-sections';

@Component({
  standalone: false,
  selector: 'app-group-configure',
  templateUrl: './group-configure.component.html',
  styleUrls: ['./group-configure.component.css']
})
export class GroupConfigureComponent implements OnInit {

  ready = false
  title = _TRANSLATE('Configure')
  breadcrumbs:Array<Breadcrumb> = []
  syncProtocol2Enabled:boolean
  // The per-form Sync screen is needed for improved two-way groups too, not only sync-protocol-2.
  improvedEnabled:boolean
  caseModuleEnabled:boolean
  groupId:string
  // Configure-area menus declared by enabled modules' manifests; empty when none contribute.
  moduleSections:Array<any> = []

  constructor(
    private serverConfig: ServerConfigService,
    private appConfigService: AppConfigService,
    private groupsService: GroupsService,
    private http: HttpClient
  ) { }

  async ngOnInit() {
    this.groupId = window.location.hash.split('/')[2]
    this.breadcrumbs = []
    const config = await this.serverConfig.getServerConfig()
    this.syncProtocol2Enabled = !!(config.enabledModules.find(module=>module==='sync-protocol-2'))
    this.caseModuleEnabled = !!(config.enabledModules.find(module=>module==='case'))
    // Improved = group doc config.improvedSync.mode OR app-config syncCompatibilityMode (what the client reads).
    let improvedFromGroupDoc = false
    let improvedFromAppConfig = false
    try {
      const group:any = await this.groupsService.getGroupInfo(this.groupId)
      improvedFromGroupDoc = !!(group && group.config && group.config.improvedSync && group.config.improvedSync.mode === 'improved')
    } catch (e) {
      improvedFromGroupDoc = false
    }
    try {
      const appConfig:any = await this.appConfigService.getAppConfig(this.groupId)
      improvedFromAppConfig = !!(appConfig && appConfig.syncCompatibilityMode === 'improved')
    } catch (e) {
      improvedFromAppConfig = false
    }
    // Read from the group's effective set (/api/:groupId/modules), not /api/modules or app-config.json.
    try {
      const manifests:any = await this.http.get(`/api/${this.groupId}/modules`).toPromise()
      this.moduleSections = moduleSectionsFor(manifests, 'configure', this.groupId)
    } catch (e) {
      this.moduleSections = []
    }
    this.improvedEnabled = improvedFromGroupDoc || improvedFromAppConfig
    this.ready = true
  }

}
