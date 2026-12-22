import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { ServerConfigService } from 'src/app/shared/_services/server-config.service';
import { ProcessMonitorService } from 'src/app/shared/_services/process-monitor.service';


@Component({
  standalone: false,
  selector: 'app-group-deploy',
  templateUrl: './group-deploy.component.html',
  styleUrls: ['./group-deploy.component.css']
})
export class GroupDeployComponent implements OnInit {

  title = _TRANSLATE('Deploy')
  breadcrumbs:Array<Breadcrumb> = []
  syncProtocol2Enabled: boolean
  groupId:string
  ready = false

  constructor(
    private serverConfig:ServerConfigService,
    private processMonitor:ProcessMonitorService,
    private route:ActivatedRoute
  ) { }

  async ngOnInit() {
    this.breadcrumbs = []
    // Use the route param, not window.location.pathname: the editor uses hash routing,
    // so pathname is just "/" and the old split() yielded undefined — which left every
    // permission-gated card hidden (group:undefined never matches stored permissions).
    this.groupId = this.route.snapshot.paramMap.get('groupId') || window.location.hash.split('/')[2]
    const process = this.processMonitor.start('group-deploy', _TRANSLATE('Loading...'))
    const config = await this.serverConfig.getServerConfig()
    this.syncProtocol2Enabled = !!(config.enabledModules.find(module=>module==='sync-protocol-2'))
    this.processMonitor.stop(process.id)
    this.ready = true
  }

}
