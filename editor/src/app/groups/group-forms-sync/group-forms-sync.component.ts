import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { TangerineFormInfo } from './../../shared/_classes/tangerine-form.class';
import { Component, OnInit, AfterViewInit, ElementRef, ViewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { GroupsService } from '../services/groups.service';
import { UserService } from '../../core/auth/_services/user.service';
import { HttpClient } from '@angular/common/http';
import { WindowRef } from 'src/app/core/window-ref.service';
import { TangerineFormsService } from '../services/tangerine-forms.service';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';
import { ServerConfigService } from 'src/app/shared/_services/server-config.service';
import { isLocked, toggleDownload, profileDownloadOn, switchOffProfileDownload } from './forms-sync-rules';


@Component({
  standalone: false,
  selector: 'app-group-forms-sync',
  templateUrl: './group-forms-sync.component.html',
  styleUrls: ['./group-forms-sync.component.css']
})
export class GroupFormsSyncComponent implements OnInit, AfterViewInit {
  title = _TRANSLATE("Form Sync")
  breadcrumbs:Array<Breadcrumb> = []
  forms;
  groupId;
  group;
  groupLabel;
  responses;
  selectedTabIndex;
  enabledModules;
  copyFormId;
  archivedForms;
  activeForms;
  groupUrl;
  formsJsonURL;
  @ViewChild('copyFormOverlay', {static: true}) copyFormOverlay: ElementRef;
  constructor(
    private route: ActivatedRoute,
    private windowRef: WindowRef,
    private groupsService: GroupsService,
    private userService: UserService,
    private tangerineForms: TangerineFormsService,
    private errorHandler: TangyErrorHandler,
    private serverConfig: ServerConfigService,
    private router: Router,
    private http: HttpClient,
  ) { }

  async ngOnInit() {
    this.breadcrumbs = [
      <Breadcrumb>{
        label: _TRANSLATE('Sync'),
        url: `sync`
      },
      <Breadcrumb>{
        label: _TRANSLATE('Form Sync'),
        url: `sync/forms`
      }
    ]
    this.route.params.subscribe(async params => {
      this.groupId = params.groupId;
      this.group = await this.groupsService.getGroupInfo(this.groupId);
      this.groupLabel = this.group.label;
      this.formsJsonURL = `./forms.json`;
    });
    try {
      await this.getForms();
      this.groupUrl = `${this.windowRef.nativeWindow.location.origin}${this.windowRef.nativeWindow.location.pathname}`;
    } catch (error) {
      this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
    }
  }

  async ngAfterViewInit() {
    // This is needed to ensure angular binds to selected Tab. The settimeout does the trick
    const config = await this.serverConfig.getServerConfig()
    this.enabledModules = config.enabledModules;
  }

  async getForms() {
    this.forms = (await this.tangerineForms.getFormsInfo(this.groupId)).map(formInfo => ({
      ...formInfo,
      printUrl: `${this.windowRef.nativeWindow.location.origin}${this.windowRef.nativeWindow.location.pathname}/#/tangy-form-editor/${this.groupId}/${formInfo.id}/print`
    }));;
    this.activeForms = this.forms.filter(form => !form.archived);
    this.archivedForms = this.forms.filter(form => form.archived);
  }

  isLocked = isLocked;
  lockedTitle = _TRANSLATE("a tablet only ever receives the profile of the person signed in on it, never anyone else's.");

  get profileDownloadOn(): boolean {
    return profileDownloadOn(this.forms || []);
  }

  toggleDownload(formId: string) { return this.saveWith(forms => toggleDownload(forms, formId)); }

  switchOffProfileDownload() { return this.saveWith(switchOffProfileDownload); }

  /** Re-read forms.json before each save (another tab may have changed it), save, then refresh the lists. */
  private async saveWith(rule: (forms: Array<TangerineFormInfo>) => Array<TangerineFormInfo>) {
    try {
      const forms = await this.tangerineForms.getFormsInfo(this.groupId);
      await this.tangerineForms.saveFormsInfo(this.groupId, <Array<TangerineFormInfo>>rule(forms));
    } catch (error) {
      this.errorHandler.handleError(_TRANSLATE('Could not save sync setup.'));
    }
    // After a refusal too: puts the switches back to what is actually stored.
    await this.getForms();
  }

}
