import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { CouchdbSyncSettings, TangerineForm, TangerineFormInfo } from './../../shared/_classes/tangerine-form.class';
import { Component, OnInit, AfterViewInit, ElementRef, ViewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { GroupsService } from '../services/groups.service';
import { UserService } from '../../core/auth/_services/user.service';
import { HttpClient } from '@angular/common/http';
import { HttpParams } from '@angular/common/http';
import { MatTabChangeEvent } from '@angular/material/tabs';
import {v4 as uuidv4} from 'uuid';;
import { WindowRef } from 'src/app/core/window-ref.service';
import { TangerineFormsService, UNDELETABLE_FORM_IDS } from '../services/tangerine-forms.service';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';
import { CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { ServerConfigService } from 'src/app/shared/_services/server-config.service';
import { EditorPresenceService } from 'src/app/shared/_services/editor-presence.service';
import { OnDestroy } from '@angular/core';
import { orderFreshForms } from './order-forms';
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';


@Component({
  standalone: false,
  selector: 'app-group-forms',
  templateUrl: './group-forms.component.html',
  styleUrls: ['./group-forms.component.css']
})
export class GroupFormsComponent implements OnInit, AfterViewInit, OnDestroy {

  title = _TRANSLATE('Forms')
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
  canManageForms = false
  // formId -> primary editor's username (someone other than me currently editing it).
  editingByMap: { [formId: string]: string } = {};
  // Set to the username of the group's primary editor when it is someone OTHER than me
  // (or me in another tab). While set, forms.json is locked: I can't add/reorder/archive.
  groupLockedBy: string = '';
  // True when the block is my own other tab/window rather than a different person.
  groupLockedBySelf = false;
  private presenceTimer: any = null;
  private me = localStorage.getItem('user_id');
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
    private presence: EditorPresenceService,
    private appDialog: AppDialogService
  ) { }

  async ngOnInit() {
    this.breadcrumbs = [
      <Breadcrumb>{
        label: _TRANSLATE('Forms'),
        url: 'forms'
      }
    ]

    this.groupId = window.location.hash.split('/')[2]
    this.group = await this.groupsService.getGroupInfo(this.groupId)
    this.groupLabel = this.group.label;
    this.formsJsonURL = `./forms.json`;

    try {
      await this.getForms();
      this.groupUrl = `${this.windowRef.nativeWindow.location.origin}${this.windowRef.nativeWindow.location.pathname}`;
      // @todo
      this.canManageForms = true
    } catch (error) {
      this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
    }
    // Heartbeat a group-level presence and poll which forms are currently being edited.
    this.presence.start(this.groupId);
    await this.refreshFormPresence();
    this.presenceTimer = setInterval(() => this.refreshFormPresence(), 15000);
  }

  ngOnDestroy() {
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    this.presence.stop();
  }

  private async refreshFormPresence() {
    const view = await this.presence.getGroupPresence(this.groupId);
    const map: { [formId: string]: string } = {};
    for (const formId of Object.keys(view.forms || {})) {
      const primary = view.forms[formId].primary;
      if (primary && primary !== this.me) map[formId] = primary;
    }
    this.editingByMap = map;
    // Group-level lock on forms.json (add / reorder / archive). I'm blocked when the primary
    // group editor is someone else, or me in a different tab/window.
    const gp = view.primaryGroupEditor;
    if (gp && (gp.user !== this.me || (gp.tabId || null) !== (this.presence.tabId || null))) {
      this.groupLockedBy = gp.user;
      this.groupLockedBySelf = gp.user === this.me;
    } else {
      this.groupLockedBy = '';
      this.groupLockedBySelf = false;
    }
  }

  // The username currently editing a form (someone other than me), or '' if free.
  editingBy(formId: string): string {
    return this.editingByMap[formId] || '';
  }

  // Guard shared by every forms.json mutation. Returns true (and shows the "not saved"
  // message) when another author owns the group lock, so the caller must not proceed.
  private blockedByGroupLock(): boolean {
    if (!this.groupLockedBy) return false;
    const msg = this.groupLockedBySelf
      ? _TRANSLATE('You already have this group open in another tab or window. Save and close it there before adding, reordering, or archiving forms here — your changes will not be saved otherwise.')
      : _TRANSLATE('%editor% is editing forms in this group right now. You cannot add, reorder, or archive forms until they finish — your changes will not be saved.').replace('%editor%', this.groupLockedBy);
    this.errorHandler.handleError(msg);
    return true;
  }

  // Distinguish a lock 409 (another author saved forms.json first) from other failures so the
  // reload-and-retry message is only shown for genuine lock conflicts.
  private isLockConflict(error): boolean {
    return error && error.status === 409;
  }

  async ngAfterViewInit() {
    // This is needed to ensure angular binds to selected Tab. The settimeout does the trick
    setTimeout(() => {
      this.selectedTabIndex = this.route.snapshot.queryParamMap.get('selectedTabIndex');
    }, 500);
    const config = await this.serverConfig.getServerConfig()
    this.enabledModules = config.enabledModules;
  }

  tabChanged(event: MatTabChangeEvent) {
    this.selectedTabIndex = event.index;
    this.router.navigate([], {
      queryParams: { selectedTabIndex: this.selectedTabIndex }
    });
  }

  async getForms() {
    this.forms = (await this.tangerineForms.getFormsInfo(this.groupId)).map(formInfo => ({
      ...formInfo,
      printUrl: `${this.windowRef.nativeWindow.location.origin}${this.windowRef.nativeWindow.location.pathname}#/tangy-form-editor/${this.groupId}/${formInfo.id}/print`
    }));;
    this.activeForms = this.forms.filter(form => !form.archived);
    this.archivedForms = this.forms.filter(form => form.archived);
  }

  async addForm() {
    if (this.blockedByGroupLock()) { return; }
    try {
      const formId = await this.tangerineForms.createForm(this.groupId, "New Form")
      this.router.navigate(['edit', formId], {relativeTo: this.route})
    } catch (error) {
      if (error && error.partial) {
        this.errorHandler.handleError(error.message);
        await this.getForms();
        return;
      }
      if (this.isLockConflict(error)) {
        await this.refreshFormPresence();
        this.blockedByGroupLock();
        return;
      }
      this.errorHandler.handleError(_TRANSLATE('Could not create Form.'));
    }
  }

  canDelete(formId: string): boolean {
    return !UNDELETABLE_FORM_IDS.includes(formId);
  }

  async deleteForm(groupId, formId) {
    if (this.blockedByGroupLock()) { return; }
    const confirmation = await this.appDialog.confirm(_TRANSLATE('Are you sure you would like to remove this form?'));
    if (!confirmation) { return; }
    try {
      await this.tangerineForms.deleteForm(groupId, formId);
      await this.getForms()
    } catch (error) {
      if (error && error.partial) {
        this.errorHandler.handleError(error.message);
        await this.getForms();
        return;
      }
      if (this.isLockConflict(error)) {
        await this.refreshFormPresence();
        this.blockedByGroupLock();
        return;
      }
      this.errorHandler.handleError(_TRANSLATE('Could not Delete Form.'));
    }
  }

  async closeCopyFormDialog() {
    this.copyFormOverlay.nativeElement.close();
    await this.getForms()
  }

  onCopyFormClick(formId: string) {
    this.copyFormId = formId;
    this.copyFormOverlay.nativeElement.open();
  }

  async onArchiveFormClick(groupId: string, formId: string) {
    if (this.blockedByGroupLock()) { return; }
    const confirmation = await this.appDialog.confirm(_TRANSLATE('Are you sure you would like to archive this form?'));
    if (!confirmation) { return; }
    try {
      await this.tangerineForms.archiveForm(groupId, formId);
      await this.getForms();
    } catch (error) {
      if (this.isLockConflict(error)) {
        await this.refreshFormPresence();
        this.blockedByGroupLock();
        return;
      }
      this.errorHandler.handleError(_TRANSLATE('Could not Archive Form.'));
    }
  }
  async onUnArchiveFormClick(groupId: string, formId: string) {
    if (this.blockedByGroupLock()) { return; }
    const confirmation = await this.appDialog.confirm(_TRANSLATE('Are you sure you would like to unarchive this form?'));
    if (!confirmation) { return; }
    try {
      await this.tangerineForms.unArchiveForm(groupId, formId);
      await this.getForms();
    } catch (error) {
      if (this.isLockConflict(error)) {
        await this.refreshFormPresence();
        this.blockedByGroupLock();
        return;
      }
      this.errorHandler.handleError(_TRANSLATE('Could not Unarchive Form.'));
    }
  }
  // Save the dragged order onto the current forms.json, not this listing's stale copies.
  // If another author added or removed a form meanwhile, nothing is written and the list reloads.
  private async saveOrder(): Promise<void> {
    const fresh = await this.tangerineForms.getFormsInfo(this.groupId);
    const ordered = orderFreshForms(fresh, [...this.activeForms, ...this.archivedForms].map(f => f.id));
    if (!ordered) {
      this.errorHandler.handleError(_TRANSLATE('The forms list changed (someone added or edited a form). Reloading the latest list — please reorder again.'));
      await this.getForms();
      return;
    }
    await this.groupsService.saveFileToGroupDirectory(this.groupId, ordered, this.formsJsonURL, true, true);
    await this.getForms();
  }

  async dropActive(event: CdkDragDrop<string[]>) {
    if (this.blockedByGroupLock()) { return; }
    const confirmation = await this.appDialog.confirm(_TRANSLATE('Change order of forms?'));
    if (confirmation) {
      try {
        moveItemInArray(this.activeForms, event.previousIndex, event.currentIndex);
        await this.saveOrder();
      } catch (error) {
        if (this.isLockConflict(error)) {
          await this.refreshFormPresence();
          this.blockedByGroupLock();
          await this.getForms();
          return;
        }
        this.errorHandler.handleError(_TRANSLATE('Could not change order of forms.'));
      }
    }
  }
  async dropArchived(event: CdkDragDrop<string[]>) {
    if (this.blockedByGroupLock()) { return; }
    const confirmation = await this.appDialog.confirm(_TRANSLATE('Change order of forms?'));
    if (confirmation) {
      try {
        moveItemInArray(this.archivedForms, event.previousIndex, event.currentIndex);
        await this.saveOrder();
      } catch (error) {
        if (this.isLockConflict(error)) {
          await this.refreshFormPresence();
          this.blockedByGroupLock();
          await this.getForms();
          return;
        }
        this.errorHandler.handleError(_TRANSLATE('Could not change order of forms.'));
      }
    }
  }
}
