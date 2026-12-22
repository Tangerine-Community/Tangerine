import { ServerConfigService } from './../../shared/_services/server-config.service';
import { AfterContentInit, OnInit, OnDestroy, ElementRef, Component, ViewChild, Inject, AfterContentChecked } from '@angular/core';
import { TextEditorComponent } from '../text-editor/text-editor.component';
import { Router, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { MatTabChangeEvent } from "@angular/material/tabs";
import {AppConfigService} from "../../shared/_services/app-config.service";
import {FormMetadata} from "../feedback-editor/form-metadata";
import {Feedback} from "../feedback-editor/feedback";
import { GroupsService } from 'src/app/groups/services/groups.service';
import { TangerineFormsService } from 'src/app/groups/services/tangerine-forms.service';
import { EditorPresenceService } from 'src/app/shared/_services/editor-presence.service';
import { Subscription } from 'rxjs';
import { Loc } from 'tangy-form/util/loc.js';
import { escapeHtml } from 'src/app/shared/html-escape';
import { paperFormHtml, inertFormHtml } from 'src/app/groups/print-form-inert';
import { fileVersionOf, isStaleSave } from 'src/app/shared/file-version';

@Component({
  standalone: false,
  selector: 'app-ng-tangy-form-editor',
  templateUrl: './ng-tangy-form-editor.component.html',
  styleUrls: ['./ng-tangy-form-editor.component.css']
})
export class NgTangyFormEditorComponent implements OnInit, OnDestroy {

  // Print mode renders #container at the top level (tab-less); edit mode renders #containerEditor
  // inside the Form Editor tab. static:false because both sit behind an *ngIf on `print`.
  @ViewChild('container', {static: false}) container: ElementRef;
  @ViewChild('containerEditor', {static: false}) containerEditor: ElementRef;
  @ViewChild('header', {static: true}) header: ElementRef;
  @ViewChild(TextEditorComponent) textEditor: TextEditorComponent;
  containerEl: any;
  selectedIndex = 0;
  print = false;
  // Print Content's "Only form elements": the questions as the tablet draws them, without the logic
  // notes and the location list. Off each time the screen opens.
  formElementsOnly = false;
  private printFormHtml = '';
  groupId;
  formId;
  groupName;
  formSrc;
  categories;
  locationListMetadata;
  serverConfig;
  form:FormMetadata;
  feedback:Feedback;
  // The group's coachProperties block, or null. Presence both shows the Feedback tab and
  // puts it in coach mode. See FeedbackEditorComponent.
  coachProperties:any = null;
  modules:any;
  hasClassModule = false
  // First-opener-wins lock: the username currently holding this form (another editor), or
  // '' when I'm the primary editor and free to save.
  lockedBy = ''
  // True when the holder is *me* in another tab/window (same user, different tabId) rather
  // than a different person — the banner wording differs.
  lockedBySelf = false
  // Set true once the user attempts an edit/save while the form is locked, so we can show a
  // "please wait until they save and exit" message (we don't disable anything — the write is
  // simply skipped and the server also rejects it).
  saveBlocked = false
  // True after an autosave that did not land for any reason other than the lock. Cleared by the
  // next save that does.
  saveFailed = false
  // Version of form.html this editor last read or wrote (X-File-Version / save response). Sent as
  // baseVersion, so a save from a copy older than the file on disk is refused, not written over it.
  formVersion: number | null = null
  // The server refused a save because someone else saved this form after it was opened here.
  staleSave = false
  private presenceSub: Subscription
  private me = localStorage.getItem('user_id')
  // Whether this form appears in the tablet's form listing. Held separately from the form
  // HTML because it lives in forms.json.
  formListed = true
  listedSaving = false

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private http: HttpClient,
    private appConfigService: AppConfigService,
    private serverConfigService:ServerConfigService,
    private groupsService:GroupsService,
    private presence: EditorPresenceService,
    private tangerineForms: TangerineFormsService
  ) { }

  get canSave(): boolean {
    return !this.lockedBy
  }

  async ngOnInit() {

    this.formId = this.route.snapshot.paramMap.get('formId');
    this.print = !!this.route.snapshot.paramMap.get('print');

    let pathArray = window.location.hash.split( '/' );
    this.groupId = pathArray[2];
    let groupName = this.groupId;
    this.groupName = groupName;
    let formJson = <any>await this.http.get(`./assets/forms.json`).toPromise()
    const thisFormInfo = formJson.find(formInfo => formInfo.id === this.formId)
    this.formSrc = thisFormInfo.src
    // Absent means listed: a form is unlisted only when it says so (forms.json is plain JSON).
    this.formListed = thisFormInfo.listed !== false
    let formHtml = await this.readForm()

    const serverConfig = await this.serverConfigService.getServerConfig()
    const appConfig = await this.appConfigService.getAppConfig(groupName);
    const appConfigCategories = appConfig.categories;
    const enabledModules = serverConfig.enabledModules;
    if (enabledModules && !!(enabledModules.find(module=>module==='class'))) {
      this.hasClassModule = true;
    }
    // A coach group reaches the same screen without the class module. `enabledModules` is
    // site-wide and cannot say "this group only", so per-group enablement is a coachProperties
    // block in the group's own app-config.json -- which also carries the kinds the screen offers.
    this.coachProperties = appConfig['coachProperties'] || null;
    // Categories is an string of an array: categories ='["one","two","three","four"]'>
    this.categories = JSON.stringify(appConfigCategories)? JSON.stringify(appConfigCategories) : '[]';
    this.serverConfig = serverConfig;

    // Transpose the location lists metadata and filter out the 'locations' properties so it doesn't kill performance
    const data = <any> await this.groupsService.getLocationLists(this.groupId)
    const removePropertyFromArray = (array, property) => {
      return array.map(({ [property]: _, ...rest }) => rest);
    };
    const locationListsMetadataJSON = removePropertyFromArray(data, 'locations')
    this.locationListMetadata = locationListsMetadataJSON ? JSON.stringify(locationListsMetadataJSON) : "";

    // Resolve the right host element now that `print` is known and the view has initialized
    // (both #container / #containerEditor sit behind an *ngIf, so they're static:false).
    this.containerEl = (this.print ? this.container : this.containerEditor).nativeElement

    this.printFormHtml = formHtml;
    this.renderFormEditor(formHtml);

    // Print Content doubles as a full backup: append the form-level handler code and, if the
    // form uses a location input, a flattened dump of the group's location list(s).
    if (this.print) {
      await this.appendPrintBackupExtras(formHtml);
    }

    // Announce that we're editing this form and watch who holds the first-opener lock.
    if (!this.print) {
      this.presence.start(this.groupId, this.formId)
      this.presenceSub = this.presence.presence$.subscribe(snapshot => {
        const primary = snapshot ? snapshot.primaryEditor : null
        // I'm locked out whenever the primary editor is a different tab than mine — whether
        // that's another user OR myself in a second tab/window (same user, different tabId).
        const isMe = !!primary && primary.user === this.me && primary.tabId === this.presence.tabId
        if (primary && !isMe) {
          this.lockedBy = primary.user
          this.lockedBySelf = primary.user === this.me
        } else {
          this.lockedBy = ''
          this.lockedBySelf = false
          this.saveBlocked = false
        }
        if (this.textEditor) this.textEditor.canSave = this.canSave
      })
    }
  }

  // The box lives in the tangy-form editor's Advanced panel, which cannot save forms.json
  // itself, so it reports the change here. Reads "Unlisted", so a tick means listed = false.
  async onListedChange(unlisted: boolean) {
    if (!this.canSave) { this.saveBlocked = true; return }
    const listed = !unlisted
    this.listedSaving = true
    try {
      await this.tangerineForms.setFormListed(this.groupId, this.formId, listed)
      this.formListed = listed
    } catch (e) {
      // forms.json carries a group-level lock of its own; a 409 means somebody else holds it.
      // Any other failure was already toasted by the service and leaves the value as stored.
      if (e && e.status === 409) { this.saveBlocked = true }
    }
    this.listedSaving = false
  }

  ngOnDestroy() {
    if (this.presenceSub) this.presenceSub.unsubscribe()
    this.presence.stop()
  }

  // Build the drag-and-drop editor from form HTML; re-run on switching back to the Form Editor
  // tab. Safe because the editor autosaves on every change.
  private renderFormEditor(formHtml: string) {
    if (!this.print) {
      this.containerEl.innerHTML = `
        <tangy-form-editor style="margin:15px" categories='${escapeHtml(this.categories)}' location-lists-metadata='${escapeHtml(this.locationListMetadata)}' files-endpoint="./media-list" ${this.serverConfig.hideSkipIf ? 'hide-skip-if':''} ${this.formListed ? '' : 'unlisted'}>
          <template>
            ${formHtml}
          </template>
        </tangy-form-editor>
      `;
      const tangyFormEditorEl = this.containerEl.querySelector('tangy-form-editor');
      tangyFormEditorEl.store.subscribe(_ => this.saveForm(tangyFormEditorEl.formHtml));
      // The Unlisted option in the Advanced panel is the one setting there that lives in
      // forms.json rather than in the form HTML, so it never reaches the store: the element
      // announces it and we own the save.
      tangyFormEditorEl.addEventListener('unlisted-change',
        (ev: any) => this.onListedChange(!!(ev.detail && ev.detail.unlisted)));
    } else {
      this.containerEl.innerHTML = `
        <style>
        .tangy-main-container {
          left : 0px;
          position:relative !important
        }
        mat-toolbar, mat-tab-header {
          display:none !important;
        }
        /* Print Content is a full read-only backup — nothing should clip; let the form flow
           freely across as many pages as needed (no page-break restrictions here). */
        /* View-only, for printing: nothing on the form can be clicked or typed into. */
        tangy-form { display: block; max-width: 100%; pointer-events: none; user-select: text; }
        /* tangy-form forces linear mode on any incomplete form and hides every closed section
           (tangy-form-reducer.js). A paper copy shows every page, so show them all. */
        tangy-form tangy-form-item[hidden] { display: block !important; }
        .tangy-print-logic {
          margin: 6px 0 14px; padding: 6px 10px; font-size: 12px; color: #000;
          background: #f5f5f5; border-left: 3px solid #6D6E71; page-break-inside: avoid;
        }
        .tangy-print-logic > strong { display: block; margin-bottom: 2px; }
        .tangy-print-logic code { white-space: pre-wrap; word-break: break-word; }
        @media print {
          html, body, .tangy-main-container, tangy-form {
            width: auto !important;
            max-width: 100% !important;
            height: auto !important;
            overflow: visible !important;
          }
        }
        .tangy-print-extras {
          margin: 15px;
          page-break-before: always;
        }
        .tangy-print-extras h2 { border-bottom: 2px solid #1E4F96; padding-bottom: 4px; }
        .tangy-print-extras pre {
          background: #f5f5f5;
          border: 1px solid #ddd;
          padding: 8px;
          white-space: pre-wrap;
          word-break: break-word;
          font-size: 12px;
        }
        .tangy-print-extras table { border-collapse: collapse; width: 100%; font-size: 12px; }
        .tangy-print-extras td, .tangy-print-extras th {
          border: 1px solid #ddd; padding: 3px 6px; text-align: left;
        }
        </style>
        <div style="margin:15px">${this.formElementsOnly ? inertFormHtml(formHtml) : paperFormHtml(formHtml)}</div>
        <div id="print-extras"></div>
      `
      // Every section open, like a paper copy. The rendered form is inert, so opening runs nothing.
      const form = this.containerEl.querySelector('tangy-form') as any
      // tangy-form builds its response after its first render; opening before that breaks its state.
      if (form) {
        const openWhenReady = () => {
          if (!form.response) return
          form.removeEventListener('TANGY_FORM_UPDATE', openWhenReady)
          // The store action alone: openAllItems() also toggles a toolbar button this form may not render.
          setTimeout(() => {
            form.store.dispatch({ type: 'OPEN_ALL_ITEMS' })
            // A paper copy has no navigation: hide each section's Back / Next / Submit, which live
            // in its shadow DOM where the page stylesheet cannot reach.
            form.querySelectorAll('tangy-form-item').forEach((item: any) => {
              if (!item.shadowRoot) return
              const style = document.createElement('style')
              style.textContent = '#back, #next, #complete { display: none !important; }'
              item.shadowRoot.appendChild(style)
            })
          })
        }
        form.addEventListener('TANGY_FORM_UPDATE', openWhenReady)
      }
    }
  }

  // On tab switch, refresh the entered tab from disk: Form Editor (0) is rebuilt from a fresh
  // fetch; Text Editor (1) reloads itself unless it has unsaved edits.
  async onTabChange(index: number) {
    this.selectedIndex = index;
    if (this.print) return;
    if (index === 0) {
      try {
        const formHtml = await this.readForm();
        this.renderFormEditor(formHtml);
      } catch (e) {
        console.log(e);
      }
    } else if (index === 1 && this.textEditor) {
      this.textEditor.onActivate();
    }
  }

  // Print Content's "Only form elements" box. Both views are inert, with every section open.
  async setFormElementsOnly(on: boolean) {
    this.formElementsOnly = on;
    this.renderFormEditor(this.printFormHtml);
    if (!on) await this.appendPrintBackupExtras(this.printFormHtml);
  }

  // Build the "backup" extras shown at the END of Print Content. Currently just the flattened
  // location list(s) — form, section and question logic is written out in-flow by paperFormHtml
  // (print-form-inert.ts), as text beside what it belongs to; none of it runs.
  private async appendPrintBackupExtras(formHtml: string) {
    const extrasEl = this.containerEl.querySelector('#print-extras');
    if (!extrasEl) return;
    const esc = (v: string) =>
      String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    let html = '';

    // Flattened location list(s), only if the form uses a location input. Inputs live inside
    // nested <template> tags, which querySelector does NOT descend into, so detect from the raw
    // markup string instead.
    const usesLocation = /<tangy-location[\s>]/i.test(formHtml);
    if (usesLocation) {
      try {
        const lists = <any>await this.groupsService.getLocationLists(this.groupId);
        const listArray = Array.isArray(lists) ? lists : lists ? [lists] : [];
        let locHtml = '';
        for (const list of listArray) {
          if (!list || !list.locations) continue;
          const flat = Loc.flatten(list);
          const levels = flat.locationsLevels || [];
          const rows = (flat.locations || [])
            .map(
              (loc: any) =>
                `<tr><td>${esc(loc.id)}</td><td>${esc(loc.label)}</td><td>${esc(
                  loc.level
                )}</td><td>${esc(loc.parent)}</td></tr>`
            )
            .join('');
          locHtml += `
            <h3>${esc(list.name || list.id || 'Location List')}</h3>
            <p>Levels: ${esc(levels.join(' › '))}</p>
            <table>
              <tr><th>ID</th><th>Label</th><th>Level</th><th>Parent</th></tr>
              ${rows}
            </table>`;
        }
        if (locHtml) {
          html += `<div class="tangy-print-extras"><h2>Location List</h2>${locHtml}</div>`;
        }
      } catch (e) {
        console.log('Print backup: could not load location lists', e);
      }
    }

    extrasEl.innerHTML = html;
  }

  // Read form.html and keep its version for the next save.
  private async readForm(): Promise<string> {
    const response = await this.http.get(this.formSrc, {responseType: 'text', observe: 'response'}).toPromise()
    this.formVersion = fileVersionOf(response.headers)
    this.staleSave = false
    return response.body
  }

  async saveForm(formHtml) {
    // First-opener-wins: if someone else holds the lock, never write — their session
    // keeps priority. Don't disable editing; just surface a message telling them to wait
    // until the other author saves and exits.
    if (!this.canSave) {
      this.saveBlocked = true
      return
    }
    let files = []
    let state = this.containerEl.querySelector('tangy-form-editor').store.getState()
    // Update forms.json.
    let formsJson
    try {
      formsJson = await this.http.get<Array<any>>(`/editor/${this.groupId}/content/forms.json`).toPromise()
    } catch (e) {
      console.log(e)
      this.saveFailed = true
      return
    }
    const updatedFormsJson = formsJson.map(formInfo => {
      if (formInfo.id !== state.form.id) return Object.assign({}, formInfo)
      return Object.assign({}, formInfo, {
        title: state.form.title
      })
    })
    files.push({
      groupId: this.groupId,
      tabId: this.presence.tabId,
      filePath:`./forms.json`,
      fileContents: JSON.stringify(updatedFormsJson)
    })
    // Update form.html. The serializer pads on-open/on-change/on-submit/on-resubmit values with
    // whitespace that accumulates on every save, so trim them. Handler JS has no `"`, so the
    // non-greedy match is safe.
    const normalizedFormHtml = formHtml.replace(
      /(\son-(?:open|change|submit|resubmit)=")([\s\S]*?)(")/g,
      (_match, pre, value, post) => pre + value.trim() + post
    )
    // form.html FIRST, with the version it was read at: if someone else saved since, it is refused and
    // the forms.json title is not written either.
    files.unshift({
      groupId: this.groupId,
      tabId: this.presence.tabId,
      filePath:`./${state.form.id}/form.html`,
      fileContents: normalizedFormHtml,
      baseVersion: this.formVersion
    })
    // Send to server.
    let errorDetected = false
    let lockRefused = false
    for (let file of files) {
      try {
        const saved = <any>await this.http.post('/editor/file/save', file).toPromise()
        if (file === files[0]) this.formVersion = saved && typeof saved.version === 'number' ? saved.version : null
      } catch (e) {
        if (isStaleSave(e)) {
          this.staleSave = true
          lockRefused = true
          break
        }
        // Server-side backstop for the lock: if another author became primary between
        // our heartbeat and this write, honor the 409 and flip into read-only mode.
        if (e && e.status === 409 && e.error && e.error.status === 'locked') {
          this.lockedBy = e.error.lockedBy || this.lockedBy
          this.lockedBySelf = !!e.error.selfOtherTab
          this.saveBlocked = true
          if (this.textEditor) this.textEditor.canSave = false
          lockRefused = true
        }
        console.log(e)
        errorDetected = true
      }
    }
    // The lock refusal has its own banner; every other failure shows the "not saved" one.
    this.saveFailed = errorDetected && !lockRefused
  }

}

