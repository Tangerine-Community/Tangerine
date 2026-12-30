import {environment} from './../../../environments/environment';
import {FormInfo, FormTemplate} from 'src/app/tangy-forms/classes/form-info.class';
import {TangyFormResponseModel} from 'tangy-form/tangy-form-response-model.js';
import {fillAltTemplate} from '../../../../../shared/html/fill-alt-template';
import {Subject} from 'rxjs';
import {TangyFormsInfoService} from 'src/app/tangy-forms/tangy-forms-info-service';
import {Component, ViewChild, ElementRef, Input, OnInit} from '@angular/core';
import {_TRANSLATE} from '../../shared/translation-marker';
import {TangyFormService} from '../tangy-form.service';
import {AppConfigService} from "../../shared/_services/app-config.service";
import {VariableService} from "../../shared/_services/variable.service";
import {MediaQueueService} from "../../sync/media-queue.service";
import { mediaBaseName, recordingExtension, savesToFile } from '../../sync/media-filename';

const sleep = (milliseconds) => new Promise((res) => setTimeout(() => res(true), milliseconds))

declare const cordova: any;

// The largest single write to a media file; Cordova turns each write into one base64 string.
const MEDIA_WRITE_BYTES = 1024 * 1024

@Component({
  standalone: false,
  selector: 'app-tangy-forms-player',
  templateUrl: './tangy-forms-player.component.html',
  styleUrls: ['./tangy-forms-player.component.css']
})
export class TangyFormsPlayerComponent implements OnInit {

  // Use one of three to do different things.
  // 1. Use this to have the component load the response for you. 
  @Input('formResponseId') formResponseId: string
  // 2. Use this if you want to attach the form response yourself.
  @Input('response') response: TangyFormResponseModel
  // 3. Use this is you want a new form response.
  @Input('formId') formId: string

  @Input('templateId') templateId: string
  @Input('location') location: any
  @Input('skipSaving') skipSaving = false
  @Input('preventSubmit') preventSubmit = false
  @Input('metadata') metadata: any

  // making these public allows parent components to subscribe to them.
  public readonly $rendered = new Subject()
  public readonly $beforeSubmit = new Subject()
  public readonly $submit = new Subject()
  public readonly $afterSubmit = new Subject()
  public readonly $resubmit = new Subject()
  public readonly $afterResubmit = new Subject()
  public readonly $saved = new Subject()
  rendered = false
  _inject = {}

  // Live "how far through the form" indicator: current open section / total visible sections.
  formProgress = 0
  showFormProgress = false

  formInfo: FormInfo
  formTemplatesInContext: Array<FormTemplate>
  formEl: any

  throttledSaveLoaded
  throttledSaveFiring
  // True while the most recent save failed; a later save that lands clears it.
  lastSaveFailed = false
  mediaFilesDir: string
  mediaFilesDirEntry
  appConfig
  window: any;
  // APK: one write chain per media file, so audio pieces land in order.
  private mediaFileWrites = new Map<string, Promise<void>>()
  @ViewChild('container', {static: true}) container: ElementRef;

  constructor(
    private tangyFormsInfoService: TangyFormsInfoService,
    private tangyFormService: TangyFormService,
    private appConfigService: AppConfigService,
    private variableService: VariableService,
    private mediaQueueService: MediaQueueService
  ) {
    this.window = window
  }

  // The input behind a media event: detail.value, or the target. An input that has left the page
  // (section closed, form exited) sends its event on the form, so the target is the form then.
  private mediaEventInput(event: any): any {
    const fromDetail = event.detail && event.detail.value
    return fromDetail && fromDetail.tagName ? fromDetail : event.target
  }

  private chainMediaWrite(filename: string, write: () => Promise<void>): void {
    const next = (this.mediaFileWrites.get(filename) || Promise.resolve())
      .then(write)
      .catch(e => console.error(`Failed to save a piece of ${filename}`, e))
    this.mediaFileWrites.set(filename, next)
  }

  private async mediaWritesSettled(filename: string): Promise<void> {
    const last = this.mediaFileWrites.get(filename)
    await last
    if (this.mediaFileWrites.get(filename) === last) this.mediaFileWrites.delete(filename)
  }

  // APK: the group's media folder; opens it when ngOnInit has not done so yet.
  private async mediaFolder(): Promise<any> {
    if (!this.mediaFilesDirEntry) {
      this.mediaFilesDirEntry = await new Promise((resolve, reject) =>
        this.window.resolveLocalFileSystemURL(this.mediaFilesDir, resolve, reject))
    }
    return this.mediaFilesDirEntry
  }

  // APK: a Cordova FileWriter on a file in the group's media folder; its length is the size on disk.
  private async mediaFileWriter(filename: string): Promise<any> {
    const folder = await this.mediaFolder()
    const fileEntry: any = await new Promise((resolve, reject) =>
      folder.getFile(filename, {create: true, exclusive: false}, resolve, reject))
    return new Promise((resolve, reject) => fileEntry.createWriter(resolve, reject))
  }

  // APK: write a blob to the group's media folder, appended to the file or replacing it.
  private async writeMediaFile(filename: string, blob: Blob, append: boolean): Promise<void> {
    const writer = await this.mediaFileWriter(filename)
    const run = (start: (w: any) => void) => new Promise<void>((resolve, reject) => {
      writer.onwriteend = () => resolve()
      writer.onerror = (e) => reject(e)
      start(writer)
    })
    if (append) {
      writer.seek(writer.length)
    } else if (writer.length > 0) {
      await run(w => w.truncate(0))
    }
    await run(w => w.write(blob))
  }

  /**
   * APK: saves a finished media file in parts of MEDIA_WRITE_BYTES.
   * @param fromPieces a recording that arrived in pieces: a file on disk of the same size is left as it is
   */
  private async saveFinishedMedia(filename: string, blob: Blob, fromPieces: boolean): Promise<void> {
    if (fromPieces && (await this.mediaFileWriter(filename)).length === blob.size) return
    for (let at = 0; at === 0 || at < blob.size; at += MEDIA_WRITE_BYTES) {
      await this.writeMediaFile(filename, blob.slice(at, at + MEDIA_WRITE_BYTES), at > 0)
    }
  }

  /**
   * The recording saved on this device for one question, from the media folder (APK) or the media queue (PWA).
   * @returns the file, or null when it is not on this device (any more)
   */
  private async savedRecording(input: any): Promise<Blob | null> {
    const filename = mediaBaseName(input.name, this.response._id) + recordingExtension(input.tagName)
    try {
      if (!this.window.isCordovaApp) return await this.mediaQueueService.getBlob(filename)
      await (this.mediaFileWrites.get(filename) || Promise.resolve())
      const folder = await this.mediaFolder()
      const fileEntry: any = await new Promise((resolve, reject) =>
        folder.getFile(filename, {create: false}, resolve, reject))
      const file: any = await new Promise((resolve, reject) => fileEntry.file(resolve, reject))
      const data: ArrayBuffer = await new Promise((resolve, reject) => {
        const zoned: any = new FileReader()
        const reader = zoned['__zone_symbol__originalInstance'] || zoned
        reader.onload = () => resolve(reader.result)
        reader.onerror = () => reject(reader.error)
        reader.readAsArrayBuffer(file)
      })
      return new Blob([data], { type: input.tagName === 'TANGY-VIDEO-CAPTURE' ? 'video/webm' : 'audio/webm' })
    } catch (e) {
      console.log(`No saved recording for ${filename}`, e)
      return null
    }
  }

  async ngOnInit() {
    this.appConfig = await this.appConfigService.getAppConfig();
    const groupId = this.appConfig.groupId
    if (this.window.isCordovaApp) {
      this.mediaFilesDir = cordova.file.externalRootDirectory + 'Documents/Tangerine/media/' + groupId + '/'
    } else {
      this.mediaFilesDir = `${_TRANSLATE('Click button to start download to desired directory.')} `
    }

    if (this.window.isCordovaApp) {
      const entry = await new Promise<Entry>((resolve, reject) => {
        this.window.resolveLocalFileSystemURL(cordova.file.externalRootDirectory, resolve, reject);
      });
      // We know this path is a directory
      const directory = entry as DirectoryEntry;
      await new Promise((resolve, reject) => {
        directory.getDirectory('Documents', {create: true}, (dirEntry) => {
          dirEntry.getDirectory('Tangerine', {create: true}, (dirEntry) => {
            dirEntry.getDirectory('media', {create: true}, (dirEntry) => {
              dirEntry.getDirectory(groupId, {create: true}, (groupDirEntry) => {
                // Keep the navigated DirectoryEntry so the write below does not have to
                // resolveLocalFileSystemURL() the full path string, which throws
                // SECURITY_ERR (FileError code 2) under Android scoped storage.
                this.mediaFilesDirEntry = groupDirEntry;
                resolve(groupDirEntry);
              }, reject);
            }, this.onErrorGetDir);
          }, this.onErrorGetDir);
        })
      })
    }
  }

  inject(name, value) {
    if (this.formEl) {
      this.formEl.inject(name, value)
    } else {
      this._inject[name] = value
    }
  }

  isDirty() {
    if (this.formEl) {
      const state = this.formEl.store.getState()
      const isDirty = state.items.some((acc, item) => item.isDirty)
      return isDirty
    } else {
      return true
    }
  }

  isComplete() {
    if (this.formEl) {
      return this.formEl.store.getState().form.complete
    } else {
      return true
    }
  }

  unlock() {
    this.formEl.unlock()
  }

  async render() {
    // Get form ingredients.
    const formResponse = this.response
      ? new TangyFormResponseModel(this.response)
      : this.formResponseId
        ? new TangyFormResponseModel(await this.tangyFormService.getResponse(this.formResponseId))
        : ''
    // happens during testing
    if (!this.response && this.formResponseId) {
      this.response = await this.tangyFormService.getResponse(this.formResponseId)
    }
    this.formId = this.formId
      ? this.formId
      : formResponse['form']['id']
    this.formInfo = await this.tangyFormsInfoService.getFormInfo(this.formId)
    this.formTemplatesInContext = this.formInfo.templates ? this.formInfo.templates.filter(template => template.appContext === environment.appContext) : []
    if (this.templateId) {
      let templateMarkup = await this.tangyFormsInfoService.getFormTemplateMarkup(this.formId, this.templateId)
      fillAltTemplate(this, templateMarkup, this.response, TangyFormResponseModel)
    } else {
      let formVersionId
      if (window.location.hostname === 'localhost') {
        // We are in preview mode, use FormInfo.src for markup.
        formVersionId = ''
      } else if (!this.formInfo.formVersions) {
        // No form versions defined, use FormInfo.src for markup.
        formVersionId = ''
      } else if (this.formInfo.formVersions && !formResponse) {
        // We have form versions defined and we are creating a new form response. Let's use the version set for use in FormInfo.formVersionId.
        formVersionId = this.formInfo.formVersionId
      } else if (formResponse["formVersionId"]) {
        // We are resuming a Form Response with the version set. Use that.
        formVersionId = formResponse["formVersionId"]
      } else if (!formResponse["formVersionId"]) {
        // Response predates form versions: use the first listed version.
        formVersionId = this.formInfo.formVersions[0].id
      }
      let formHtml = await this.tangyFormService.getFormMarkup(this.formId, formVersionId)
      // Put the form on the screen.
      const container = this.container.nativeElement
      container.innerHTML = formHtml
      let formEl = container.querySelector('tangy-form')
      this.formEl = formEl;
      // tangy-form sets these labels in English and never translates them; a new `t` object so Polymer re-renders.
      formEl.t = {
        summary: _TRANSLATE('summary'),
        response: _TRANSLATE('response'),
        openAllItems: _TRANSLATE('Open All Items'),
        closeAllItems: _TRANSLATE('Close All Items')
      }
      for (let name of Object.keys(this._inject)) {
        this.formEl.inject(name, this._inject[name])
      }
      // Put a response in the store by issuing the FORM_OPEN action.
      if (formResponse) {
        formEl.response = formResponse
      } else {
        formEl.newResponse()
        this.formResponseId = formEl.response._id
        formEl.response.formVersionId = this.formInfo.formVersionId
        if (this.appConfig.syncProtocol === '2') {
          this.throttledSaveResponse(formEl.response)
        }
      }
      this.response = formEl.response
      // Drive the bottom progress bar; updates on every state change (incl. section nav).
      this.updateFormProgress(formEl.store.getState())
      formEl.addEventListener('TANGY_FORM_UPDATE', _ => this.updateFormProgress(_.target.store.getState()))
      // A question asks for its saved recording to play it again, for example after an app restart.
      formEl.addEventListener('TANGY_MEDIA_REQUEST', (event: any) =>
        event.detail.provide(this.savedRecording(this.mediaEventInput(event))))
      // Listen up, save in the db.
      if (!this.skipSaving) {
        await this.variableService.set('incomplete-response-id', this.response._id);
        formEl.addEventListener('TANGY_FORM_UPDATE', _ => {
          let response = _.target.store.getState()
          this.throttledSaveResponse(response)
        })
        // Audio/video recordings arrive in 5 s pieces; TANGY_MEDIA_UPDATE brings the finished file.
        // A resumed recording sends `part`, written to its own file (`_p<n>`).
        formEl.addEventListener('TANGY_MEDIA_CHUNK', (event: any) => {
          const input = this.mediaEventInput(event)
          if (input.tagName !== 'TANGY-AUDIO-RECORDING' && input.tagName !== 'TANGY-VIDEO-CAPTURE') return
          const filename = mediaBaseName(input.name, this.response._id, event.detail.part) + recordingExtension(input.tagName)
          const type = input.tagName === 'TANGY-VIDEO-CAPTURE' ? 'video/webm' : 'audio/webm'
          const { index, data } = event.detail
          if (this.window.isCordovaApp) {
            this.chainMediaWrite(filename, async () => {
              if (index === 0) this.mediaQueueService.startRecording(filename)
              await this.writeMediaFile(filename, data, index > 0)
              if (index === 0) {
                await this.mediaQueueService.enqueueFileRef(filename, `${this.mediaFilesDir}${filename}`, type, this.response._id)
              }
            })
          } else {
            this.mediaQueueService.appendPart(filename, index, data, this.response._id)
              .catch(e => console.error(`Failed to save a piece of ${filename}`, e))
          }
        }, true)
        formEl.addEventListener('TANGY_MEDIA_UPDATE', async event => {
          // An input that has left the page sends its media on the form itself; the input is in detail.value.
          const input = this.mediaEventInput(event)

          // Not cancelling the event is what keeps an answer a file: the input checks the event's result
          // as soon as it is dispatched, and only a cancelled event makes it write base64 into the response.
          if (savesToFile(input.tagName, this.appConfig.mediaFileStorageLocation)) {
            let filename = mediaBaseName(input.name, this.response._id, event.detail && event.detail.part)
            const domString = input.value
            console.log("Caught TANGY_MEDIA_UPDATE event at: " + filename)
            {
              async function getBlob() {
                return new Promise((resolve, reject) => {
                  function reqListener() {
                    console.log(`this.response type: ${this.response?.type} size: ${this.response?.size} `);
                    let extension
                    if (this.response.type === 'image/jpeg') {
                      extension = '.jpg'
                    } else if (this.response.type === 'image/png') {
                      extension = '.png'
                    } else if (this.response.type === 'audio/mpeg') {
                      extension = '.mp3'
                    } else if (this.response.type === 'video/mp4') {
                      extension = '.mp4'
                    } else if (this.response.type === 'text/csv') {
                      extension = '.csv'
                    } else if (this.response.type === 'application/pdf') {
                      extension = '.pdf'
                    } else if (this.response.type === 'application/msword') {
                      extension = '.doc'
                    } else if (this.response.type === 'application/vnd.ms-excel') {
                      extension = '.xls'
                    } else if (this.response.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
                      extension = '.xlsx'
                    } else if (this.response.type === 'application/zip') {
                      extension = '.zip'
                    } else if (this.response.type === 'application/json') {
                      extension = '.json'
                    } else if (this.response.type === 'application/xml') {
                      extension = '.xml'
                    } else if (this.response.type === 'image/svg+xml') {
                      extension = '.svg'
                    } else if (this.response.type === 'audio/wav') {
                      extension = '.wav'
                    } else if (this.response.type === 'video/webm') {
                      extension = '.webm'
                    } else if (this.response.type === 'audio/webm') {
                      extension = '.weba'
                    }
                    filename = filename + extension
                    resolve(this.response)
                  }

                  const xhr = new XMLHttpRequest();
                  xhr.open('GET', domString, true);
                  xhr.addEventListener("load", reqListener);
                  xhr.responseType = 'blob';
                  xhr.send();
                })
              }

              let blob = await getBlob() as Blob

              if (this.window.isCordovaApp) {
                // APK: write the blob to Documents/Tangerine/media/<group>/ for media sync.
                // Prefer the DirectoryEntry from ngOnInit; resolveLocalFileSystemURL can throw code 2.
                if (!this.mediaFilesDirEntry) {
                  try {
                    this.mediaFilesDirEntry = await new Promise((resolve, reject) =>
                      this.window.resolveLocalFileSystemURL(this.mediaFilesDir, resolve, reject)
                    );
                  } catch (e) {
                    let message = "Unable to access " + this.mediaFilesDir + " Error: " + JSON.stringify(e);
                    console.error(message)
                    alert(message)
                  }
                }
                if (this.mediaFilesDirEntry) {
                  const fromPieces = input.tagName === 'TANGY-AUDIO-RECORDING' || input.tagName === 'TANGY-VIDEO-CAPTURE'
                  this.chainMediaWrite(filename, async () => {
                    try {
                      await this.saveFinishedMedia(filename, blob, fromPieces)
                      console.log(`Media file stored at ${this.mediaFilesDir}${filename}`)
                    } catch (e) {
                      console.error(`Failed to save ${filename}`, e)
                      alert(`${_TRANSLATE('Write Failed')}` + (e && e.code ? ` (${e.code})` : ''))
                    }
                    // Record the file in the per-group media queue so sync can find it
                    // WITHOUT listing the directory (scoped storage blocks readEntries).
                    await this.mediaQueueService.enqueueFileRef(filename, `${this.mediaFilesDir}${filename}`, this.response.type, this.response._id)
                    await this.mediaQueueService.finishRecording(filename)
                    console.log(`Media file ref queued: ${filename}`)
                  })
                  await this.mediaWritesSettled(filename)
                }
              } else {
                // PWA: stage the blob in the local-only media queue (never replicated) for media sync.
                // The response keeps the blob URL, not a data URL.
                try {
                  await this.mediaQueueService.enqueue(filename, blob, this.response._id)
                  await this.mediaQueueService.finishRecording(filename)
                  console.log(`Media file staged in PWA media queue: ${filename}`)
                } catch (e) {
                  console.error('Failed to stage media file in PWA media queue', e)
                  alert(`${_TRANSLATE('Failed to save media file')}: ` + JSON.stringify(e))
                }
              }
            }
          } else {
            console.log("Saving media files to database.")
            event.preventDefault()
          }
        }, true)
      }
      formEl.addEventListener('before-submit', (event) => {
        this.$beforeSubmit.next(true)
      })
      formEl.addEventListener('submit', (event) => {
        if (this.preventSubmit) event.preventDefault()
        this.$submit.next(true)
      })
      formEl.addEventListener('after-submit', async (event) => {
        if (this.preventSubmit) event.preventDefault()
        if (!(await this.savesSettled())) return
        this.$afterSubmit.next(true)
      })
      formEl.addEventListener('resubmit', async (event) => {
        if (this.preventSubmit) event.preventDefault()
        if (!(await this.savesSettled())) return
        this.$resubmit.next(true)
      })
      formEl.addEventListener('after-resubmit', async (event) => {
        if (this.preventSubmit) event.preventDefault()
        if (!(await this.savesSettled())) return
        this.$afterResubmit.next(true)
      })
    }
    this.$rendered.next(true)
    this.rendered = true
  }

  // Progress: last open section / sections not disabled by skip logic (filter on `disabled`, not `hidden`).
  // Single-section forms fall back to an input-fill ratio.
  updateFormProgress(state) {
    const sections = (state && state.items)
      ? state.items.filter(item => item && !item.disabled)
      : []
    const total = sections.length
    this.showFormProgress = true
    if (total > 1) {
      let index = -1
      for (let i = total - 1; i >= 0; i--) {
        if (sections[i].open) { index = i; break }
      }
      if (index < 0) {
        index = (state.form && state.form.complete) ? total - 1 : 0
      }
      this.formProgress = Math.round(((index + 1) / total) * 100)
      return
    }
    // Single-section (or no sections): use filled visible inputs / total visible inputs.
    if (state && state.form && state.form.complete) {
      this.formProgress = 100
      return
    }
    let totalInputs = 0
    let filled = 0
    sections.forEach(item => (item.inputs || []).forEach(input => {
      if (!input || input.hidden) return
      totalInputs++
      const value = input.value
      const hasValue = Array.isArray(value)
        ? value.length > 0
        : (value !== undefined && value !== null && value !== '')
      if (hasValue) filled++
    }))
    this.formProgress = totalInputs > 0 ? Math.round((filled / totalInputs) * 100) : 0
  }

  setTemplate(templateId) {
    this.templateId = templateId
    this.render()
  }

  // Prevent parallel saves which leads to race conditions. Only save the first and then last state of the store.
  // Everything else in between we can ignore.
  async throttledSaveResponse(response) {
    // If already loaded, return.
    if (this.throttledSaveLoaded) return
    // Throttle this fire by waiting until last fire is done.
    if (this.throttledSaveFiring) {
      this.throttledSaveLoaded = true
      while (this.throttledSaveFiring) await sleep(200)
      this.throttledSaveLoaded = false
    }
    // Fire it. Callers are event listeners that do not await, so the failure is shown here (once per
    // run of failures, not on every keystroke) and the flag is always cleared, or autosave stops.
    this.throttledSaveFiring = true
    try {
      await this.saveResponse(response)
      this.lastSaveFailed = false
    } catch (e) {
      console.error('Saving the form response failed', e)
      if (!this.lastSaveFailed) alert(_TRANSLATE('Error saving. Please try again.'))
      this.lastSaveFailed = true
    } finally {
      this.throttledSaveFiring = false
    }
  }

  // Wait for an in-flight save. False when the last save failed: submit must not go on as if saved.
  async savesSettled() {
    while (this.throttledSaveFiring === true) await sleep(1000)
    return !this.lastSaveFailed
  }

  async saveResponse(state) {
    let stateDoc = await this.tangyFormService.getResponse(state._id)
    if (stateDoc && stateDoc['complete'] && state.complete && stateDoc['form'] && !stateDoc['form'].hasSummary) {
      // Since what is in the database is complete, and it's still complete, and it doesn't have 
      // a summary where they might add some input, don't save! They are probably reviewing data.
    } else {
      // only reset incomplete-response-id when the form is complete. If the form is abandoned midway, do not reset incomplete-response-id.
      if (stateDoc && stateDoc['complete'] && state.complete) {
        await this.variableService.set('incomplete-response-id', null);
      }

      // reset some values.
      state["uploadDatetime"] = ""
      state["_rev"] = stateDoc._rev

      // add metadata
      stateDoc = {
        ...state,
        location: this.location || state.location,
        ...this.metadata
      }   
      // now save the responseDoc.
      await this.tangyFormService.saveResponse(stateDoc)
    }
    this.response = state
    this.$saved.next(state)
  }

  print() {
    window.print();
  }

  onErrorGetDir(e) {
    console.log("Error: " + e)
    let errorMessage
    if (e && e.code && e.code === 1) {
      errorMessage = "File or directory not found."
    } else {
      errorMessage = e
    }
    const message = `<p>${_TRANSLATE('Error creating directory. Error: ')} ${errorMessage}</p>`
    console.log(message)
  }

}
