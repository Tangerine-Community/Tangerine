import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { ServerConfigService } from 'src/app/shared/_services/server-config.service';
import { UserService } from 'src/app/core/auth/_services/user.service';
import { HttpClient } from '@angular/common/http';
import { moduleSectionsFor, ModuleSection } from '../module-sections';

@Component({
  standalone: false,
  selector: 'app-group-author',
  templateUrl: './group-author.component.html',
  styleUrls: ['./group-author.component.css']
})
export class GroupAuthorComponent implements OnInit {

  title = _TRANSLATE('Author')
  breadcrumbs:Array<Breadcrumb> = []
  groupId
  // Author-area cards each module the group runs declares in its manifest (slot: author), e.g. the
  // Form Library. Same mapping as the Data and Configure pages.
  moduleSections: Array<ModuleSection> = []

  constructor(private http: HttpClient) {
    this.groupId = window.location.hash.split('/')[2]
  }

  async ngOnInit() {
    this.breadcrumbs = []
    try {
      const manifests: any = await this.http.get(`/api/${this.groupId}/modules`).toPromise()
      this.moduleSections = moduleSectionsFor(manifests, 'author', this.groupId)
    } catch (e) {
      this.moduleSections = []
    }
  }

 }
