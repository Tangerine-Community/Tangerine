import { Router } from '@angular/router';
import { MenuService } from './../shared/_services/menu.service';
import { Component, OnInit, OnDestroy } from '@angular/core';
import { GroupsService } from './services/groups.service';
import { TruncatePipe } from '../pipes/truncate';
import { TangyErrorHandler } from '../shared/_services/tangy-error-handler.service';
import { _TRANSLATE } from '../shared/_services/translation-marker';
import { EditorPresenceService } from '../shared/_services/editor-presence.service';
// import {RegistrationService} from '../registration/services/registration.service';
// import { AuthService } from '../auth.service';
import moment from 'moment'

@Component({
  standalone: false,
  // selector: 'app-groups',
  templateUrl: './groups.component.html',
  styleUrls: ['./groups.component.css'],
})
export class GroupsComponent implements OnInit, OnDestroy {

  groups;
  breakpoint;
  moment;
  // groupId -> other usernames currently working in that group (self excluded).
  presenceByGroup: { [groupId: string]: string[] } = {};
  private presenceTimer: any = null;
  private me = localStorage.getItem('user_id');

  constructor(
    private menuService:MenuService,
    private groupsService: GroupsService,
    private errorHandler: TangyErrorHandler,
    private presence: EditorPresenceService
  ) {
    this.moment = moment
  }


  async ngOnInit() {
    this.breakpoint = (window.innerWidth <= 832) ? 1 : 3;
    await this.getData();
    this.menuService.setContext(_TRANSLATE('Groups'), '', 'groups')
    this.onResize(window);
    await this.refreshPresence();
    this.presenceTimer = setInterval(() => this.refreshPresence(), 15000);
  }

  ngOnDestroy() {
    if (this.presenceTimer) clearInterval(this.presenceTimer);
  }

  private async refreshPresence() {
    const rows = await this.presence.getGroupsPresence();
    const map: { [groupId: string]: string[] } = {};
    for (const row of rows) {
      const others = (row.users || []).filter(u => u !== this.me);
      if (others.length) map[row.groupId] = others;
    }
    this.presenceByGroup = map;
  }

  othersIn(groupId: string): string[] {
    return this.presenceByGroup[groupId] || [];
  }

  onResize(target) {
    this.breakpoint = (target.innerWidth <= 832) ? 1 : 3;
  }

  async getData() {
    try {
      this.groups = await this.groupsService.getAllGroups();
    } catch (error) {
      this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
    }
  }

  navigateToGroup(groupId) {
    window.location.href = `${window.location.origin}/app/${groupId}/index.html#/groups/${groupId}`
  }

}
