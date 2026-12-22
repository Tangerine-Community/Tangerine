import { ServerConfigService } from './../../shared/_services/server-config.service';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { ActivatedRoute } from '@angular/router';
import { Component, OnInit } from '@angular/core';
import { UserService } from 'src/app/core/auth/_services/user.service';
import { ProcessMonitorService } from 'src/app/shared/_services/process-monitor.service';
import { HttpClient } from '@angular/common/http';
import { AppConfig } from '../../../../../client/src/app/shared/_classes/app-config.class';
import { FormInfo } from 'src/app/tangy-forms/classes/form-info.class';
import { moduleSectionsFor } from '../module-sections';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';

@Component({
  standalone: false,
  selector: 'app-group-data',
  templateUrl: './group-data.component.html',
  styleUrls: ['./group-data.component.css']
})
export class GroupDataComponent implements OnInit {

  title = _TRANSLATE('Data')
  breadcrumbs:Array<Breadcrumb> = []
  config:any = { enabledModules: [] }
  ready = false
  groupId;
  showUploads:boolean
  // Data-area menus each enabled module declares in its manifest (slot: data), from the group's
  // EFFECTIVE enabled set -- so e.g. Roster shows a Data card only when the roster module is on for
  // this group. Same generic render as the Configure area; a module adds its own card, no core edit.
  moduleSections:Array<any> = []

  constructor(
    private serverConfig: ServerConfigService,
    private userService:UserService,
    private http: HttpClient,
    private route: ActivatedRoute,
    private processMonitor:ProcessMonitorService
  ) { }

  async ngOnInit() {
    const process = this.processMonitor.start('group-data', _TRANSLATE('Loading...'))
    this.config = await this.serverConfig.getServerConfig()
    this.groupId = this.route.snapshot.paramMap.get('groupId');
    // Fetch this group's content (not the editor's bundled /assets, which has no forms.json /
    // app-config.json — that path 404s under base-href "/"). Matches app-config.service and
    // feedback.service, which read the group-scoped content endpoint.
    const forms = <Array<FormInfo>>await this.http.get(`/editor/${this.groupId}/content/forms.json`).toPromise()
    const appConfig = <AppConfig>await this.http.get(`/editor/${this.groupId}/content/app-config.json`).toPromise()
    // Show uploads if this is not a Case module group or if it is a Case module group and there is a form listed for being created independent of a Case.
    if (
      appConfig.homeUrl !== 'case-home' ||
      forms.find(form => form.type !== 'case' && form.listed === true)
    ) {
      this.showUploads = true
    } else {
      this.showUploads = false
    }
    try {
      const manifests:any = await this.http.get(`/api/${this.groupId}/modules`).toPromise()
      this.moduleSections = moduleSectionsFor(manifests, 'data', this.groupId)
    } catch (e) {
      this.moduleSections = []
    }
    this.ready = true
    this.processMonitor.stop(process.id)
  }

}
