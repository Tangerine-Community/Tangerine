import { Component, ElementRef, OnInit, ViewChild } from '@angular/core';
import { Breadcrumb } from 'src/app/shared/_components/breadcrumb/breadcrumb.component';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import {GroupsService} from "../services/groups.service";
import {AuthenticationService} from "../../core/auth/_services/authentication.service";

@Component({
  standalone: false,
  selector: 'app-group-database-conflicts',
  templateUrl: './group-database-conflicts.component.html',
  styleUrls: ['./group-database-conflicts.component.css']
})
export class GroupDatabaseConflictsComponent implements OnInit {

  title = _TRANSLATE('Database Conflicts')
  @ViewChild('container', {static: true}) container: ElementRef;
  breadcrumbs:Array<Breadcrumb> = []
  group;

  constructor(
    private groupsService: GroupsService,
    private authenticationService: AuthenticationService
  ) {}

  async ngOnInit() {
    this.group = await this.groupsService.getGroupInfo(window.location.hash.split('/')[2])
    this.breadcrumbs = [
      <Breadcrumb>{
        label: _TRANSLATE('Database Conflicts'),
        url: 'database-conflicts'
      }
    ]

    const canAdministerCouchdbServer = await this.authenticationService.doesUserHaveAPermission(this.group._id, 'can_administer_couchdb_server');
    if (canAdministerCouchdbServer) {
      // No CouchDB credential reaches the browser: the component uses the permission-gated
      // `/api/<groupId>/couch/<groupId>` route, authorized by the httpOnly session cookie.
      const element: any = document.createElement('couchdb-conflict-manager')
      element.dbUrl = `${window.location.origin}/api/${this.group._id}/couch/${this.group._id}`
      // Display only: the server stamps attribution from the session identity.
      element.username = localStorage.getItem('user_id')
      this.container.nativeElement.innerHTML = ''
      this.container.nativeElement.appendChild(element)
    }

  }

}
