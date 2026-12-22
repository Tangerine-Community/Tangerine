import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { GroupsService } from './../services/groups.service';
import { Component, OnInit, OnDestroy } from '@angular/core';
import { AuthenticationService } from 'src/app/core/auth/_services/authentication.service';
import { EditorPresenceService } from 'src/app/shared/_services/editor-presence.service';
import { Subscription } from 'rxjs';


@Component({
  standalone: false,
  selector: 'app-group',
  templateUrl: './group.component.html',
  styleUrls: ['./group.component.css']
})
export class GroupComponent implements OnInit, OnDestroy {

  title:string = ''
  breadcrumbs:Array<Breadcrumb>
  group
  ready = false
  // Other authors currently active anywhere in this group (self excluded).
  othersInGroup: string[] = []
  private presenceSub: Subscription
  private me = localStorage.getItem('user_id')
  constructor(
    private groupsService: GroupsService,
    private authenticationService: AuthenticationService,
    private presence: EditorPresenceService
  ) {}

  async ngOnInit() {
    this.group = await this.groupsService.getGroupInfo(window.location.hash.split('/')[2])
    this.title = this.group.label
    this.breadcrumbs = []
    await this.authenticationService.getUserGroupPermissionsByGroupName(this.group._id);
    // Heartbeat a group-level (no formId) presence and reflect who else is here.
    this.presence.start(this.group._id)
    this.presenceSub = this.presence.presence$.subscribe(snapshot => {
      const users = snapshot ? (snapshot.users || []).map(u => u.user) : []
      this.othersInGroup = Array.from(new Set(users.filter(u => u !== this.me)))
    })
    this.ready = true
  }

  ngOnDestroy() {
    if (this.presenceSub) this.presenceSub.unsubscribe()
    this.presence.stop()
  }
}
