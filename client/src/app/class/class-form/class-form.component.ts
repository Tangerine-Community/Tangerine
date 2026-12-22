import { markArchived } from '../../shared/_services/is-archived';
import {ChangeDetectorRef, Component, ElementRef, OnInit, ViewChild} from '@angular/core';
import {ActivatedRoute, Router} from "@angular/router";
import {ClassUtils} from "../class-utils";
import {TangyFormResponseModel} from "tangy-form/tangy-form-response-model";
import {TeachApiService} from "../_services/teach-api.service";
import {TangyFormService} from "../../tangy-forms/tangy-form.service";
import {Subject} from "rxjs";
import {VariableService} from "../../shared/_services/variable.service";
import {_TRANSLATE} from "../../shared/translation-marker";
import {ClassFormsPlayerComponent} from "../class-forms-player.component";
import {AppConfigService} from "../../shared/_services/app-config.service";
import {behaviorPercentage} from "../_services/scoring-triplet";

const sleep = (milliseconds) => new Promise((res) => setTimeout(() => res(true), milliseconds))

@Component({
  standalone: false,
  selector: 'app-class-form',
  templateUrl: './class-form.component.html',
  styleUrls: ['./class-form.component.css']
})
export class ClassFormComponent implements OnInit {

  formResponseId:string
  response:TangyFormResponseModel
  formId:string
  
  $saved = new Subject()
  
  @ViewChild('buildContainer', {static: true}) buildContainer: ElementRef;
  @ViewChild('container', {static: true}) container: ElementRef;
  @ViewChild('formPlayer', {static: true}) formPlayer: ClassFormsPlayerComponent
  responseId;
  curriculum;
  curriculumLabel: string;
  studentId;
  classId;
  classUtils: ClassUtils;
  viewRecord = false;
  formHtml;
  formResponse;
  reportDate: string;
  returnUrl: string;
  repeatOf: string;
  throttledSaveLoaded;
  throttledSaveFiring;
  
  hasEventFormRedirect = false
  eventFormRedirectUrl = ''
  eventFormRedirectBackButtonText = ''
  
  newForm = false;
  actionsOpen = false;
  actionBusy = false;
  leave: { reason: string, label: string, effectiveDate: string, note: string } | null = null;
  leaveReasons: { id: string, label: string }[] = [];
  leaveReason = '';
  today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  constructor(
    private route: ActivatedRoute,
    private hostElementRef: ElementRef,
    private router: Router,
    private teach: TeachApiService,
    private tangyFormService: TangyFormService,
    private variableService: VariableService,
    private appConfigService: AppConfigService,
    private ref: ChangeDetectorRef
  ) {
    ref.detach()
  }

  async ngOnInit(): Promise<void> {
    await this.teach.initForms();
    this.classUtils = new ClassUtils();
    setTimeout(() => this.hostElementRef.nativeElement.classList.add('hide-spinner'), 3000)
    
    this.hasEventFormRedirect = window['eventFormRedirect'] ? true : false
    this.eventFormRedirectUrl = window['eventFormRedirect']
    
    this.route.queryParams.subscribe(async params => {
      this.responseId = params['responseId'];
      this.formId = params['formId']; // corresponds to the form_item.id
      this.classId = params['classId'];
      this.curriculum = params['curriculum']; // corresponds to form.id
      this.curriculumLabel = params['curriculumLabel']; // corresponds to form.id
      this.studentId = params['studentId'];
      this.viewRecord = params['viewRecord'];
      this.reportDate = params['reportDate'];
      this.newForm = params['newForm'];
      this.returnUrl = params['returnUrl'];
      // Set by startRepeat: this sitting is a re-sit of one section and is saved as its own record.
      this.repeatOf = params['repeatOf'];
      if (typeof this.formId === 'undefined') {
        // this is student reg or class reg.
        this.formId = this.curriculum;
      }
      const formHtml = await this.tangyFormService.getFormMarkup(this.curriculum)
      if (typeof this.studentId !== 'undefined') {
        if (typeof this.responseId === 'undefined') {
          // work-around for attendance records, which differ from usual class records.
          // Only the selectCheckbox function in class-forms-player.component.ts sets this param.
          if (!this.newForm && !this.repeatOf) {
            // This is either a new subtest or from a stale dashboard, so check using the curriculum and student id
            const responses = await this.teach.getResponsesByStudentId(this.studentId);
            for (const response of responses as any[]) {
              // A re-sit record is never the child's main record.
              if (response.doc.repeatOf) { continue; }
              // The record's own class wins; the snapshot is the pre-version-32 fallback. Comparing
              // against the snapshot would match on the child's enrolment list rather than on the
              // class being worked in, and an enrolment list never equals a single class id.
              const respClassId = response.doc.classId
                || (response.doc.metadata && response.doc.metadata.studentRegistrationDoc
                  ? response.doc.metadata.studentRegistrationDoc.classId : undefined);
              const respCurrId = response.doc.form.id;
              if (respClassId === this.classId && respCurrId === this.curriculum) {
                this.formResponse = response.doc;
              }
            }
          }
        } else {
          this.formResponse = await this.teach.getClassResponse(this.responseId);
        }
        if (typeof this.formResponse !== 'undefined') {
          this.formResponse.form.complete = false
        }
        this.formPlayer.response = this.formResponse
        // const buildContainer = this.buildContainer.nativeElement
        let templateEl = document.createElement('template');
        templateEl.innerHTML = formHtml
        const buildContainer = templateEl.content
        const curriculumFormsList = await this.classUtils.createCurriculumFormsList(formHtml);
        const itemsToDisable = [];
        // disable all tangy-form-items except for the one you want to view.
        for (const el of curriculumFormsList) {
          if (el['id'] !== this.formId) {
            itemsToDisable.push(el['id']);
            buildContainer.querySelector('#' + el['id']).remove()
          }
        }
        // const container = this.container.nativeElement
        // container.innerHTML = buildContainer.innerHTML
        this.formPlayer.formHtml = templateEl.innerHTML
      } else {
        // For new student-registration etc.
        this.formPlayer.formHtml = formHtml
      }
      this.ref.detectChanges()

      // this.formPlayer.formEl.addEventListener('TANGY_FORM_UPDATE', async (event) => {
      this.formPlayer.$afterSubmit.subscribe((state:any) => this.onAfterSubmit(state))
      await this.formPlayer.render()
      if (this.studentId && params['open'] === 'edit') { this.enableEditing(this.studentId, this.classId, null) }
      if (this.studentId && this.classId && params['open'] === 'transfer') { await this.openActions() }
    })
  }
  
  async onAfterSubmit(state: any) {
    state.complete = false
    if (typeof this.formResponse !== 'undefined') {
      // let formItems = []
      if (this.formResponse.items) {
        this.formResponse.items = this.formResponse.items.forEach(item => {
          if (item.id !== this.formId) {
            state.items.push(item)
          }
        });
      } else {
        // this.formResponse.items may be null because this is a new response that formerly had no items.
        // This can happen when a user views a form but does not enter anything.
      }
    }
    if (state.form.id === 'class-registration') {
      if (typeof state.metadata?.randomId === 'undefined') {
        if (typeof state.metadata === 'undefined') {
          state.metadata = {};
        }
        state.metadata['randomId'] = this.classUtils.makeId(6);
      }
    }
    if (state.form.id !== 'student-registration' && state.form.id !== 'class-registration') {
      const studentRegistrationDoc = await this.teach.getClassResponse(this.studentId);
      const srValues = this.classUtils.getInputValues(studentRegistrationDoc);
      srValues['id'] = this.studentId;
      state.metadata = {'studentRegistrationDoc': srValues};
      // Stamp the class the work was done under; the snapshot's enrolment may be a list, and
      // the by-class views key on this `classId`.
      state.classId = this.classId;
      // A re-sit names its main record and its one section. Kept on re-save of an existing re-sit too.
      const repeatOf = this.repeatOf || (this.formResponse && this.formResponse.repeatOf);
      if (repeatOf) {
        state.repeatOf = repeatOf;
        state.repeatSection = (this.formResponse && this.formResponse.repeatSection) || this.formId;
      }
    }
    try {
      await this.throttledSaveResponse(state)
    } catch (e) {
      // Stay on the form: navigating away would read as saved.
      console.error('Saving the class form failed', e)
      alert(_TRANSLATE('Error saving. Please try again.'))
      return
    }
    // Reset vars and set to this new class-registration
    if (state.form.id === 'class-registration' && !this.formResponse) {
      await this.teach.selectNewestClass();
    }

    if (state.form.id === 'form-internal-behaviour' && !this.formResponse) {
      // Look up today's behaviour scores form and add this score to it
      let currentBehaviorReport, savedBehaviorList = null;
      try {
        const type = "behavior"
        const ctx = await this.teach.getContext()
        const currentClass = await this.teach.getClassDoc(ctx.classId)
        // const reportDate = DateTime.local().toISODate()
        // const formInfo = await this.tangyFormsInfoService.getFormInfo(this.curriculum)
        // const curriculumLabel = formInfo.title
        const ignoreCurriculumsForTracking = this.teach.getValue('ignoreCurriculumsForTracking', currentClass)
        // The behaviour register is keyed on the curriculum id (curriculum.name), not its label,
        // matching how getBehavior writes it.
        const curId = ignoreCurriculumsForTracking ? '' : (ctx.curriculumId || '')
        const randomId = currentClass.metadata?.randomId
        const docArray = await this.teach.searchDocs(type, currentClass, this.reportDate, null, curId, randomId, false)
          currentBehaviorReport = docArray? docArray[0]?.doc : null
        // savedBehaviorList = currentBehaviorReport?.studentBehaviorList
        // No register for today is not a failed save: there is nothing to write the score into.
        if (!currentBehaviorReport) {
          console.warn('Behaviour score: no behaviour register for ' + this.reportDate + '; score not written back.')
        }
        const currentStudent = currentBehaviorReport?.studentBehaviorList?.find((thisStudent) => {
          return thisStudent.id === this.studentId
        })
        if (currentStudent) {
          currentStudent['behavior'] = {}
          const usingScorefield = state.items[0].inputs.find(input => input.name === state['form']['id'] + '_score');
          const intScore = usingScorefield.value
          currentStudent['behavior']['formResponseId'] = state._id
          currentStudent['behavior']['internal'] = intScore
          currentStudent['behavior']['internalPercentage'] = behaviorPercentage(state.items[0])
          await this.teach.saveDoc(currentBehaviorReport)
        }
      } catch (e) {
        // The response saved but the register did not: the dashboard would not show this score.
        console.error('Writing the behaviour score to the register failed', e)
        alert(_TRANSLATE('Error saving. Please try again.'))
        return
      }
    }
    const appConfig = await this.appConfigService.getAppConfig()
    const url = appConfig.homeUrl

    if (window['eventFormRedirect']) {
      // await this.router.navigate(['case', 'event', this.caseService.case._id, this.caseEvent.id])
      await this.router.navigate(['class-form'], { queryParams:
          { curriculum: this.curriculum, classId: this.classId, newForm: this.newForm, queryParamsHandling: 'preserve',
            preserveFragment: true }
      });
      // /class-form?curriculum=student-registration&classId=' + classId + '&newForm=true';
      // '/class-form?curriculum=student-registration&classId=d4605997-8a4f-4027-a52b-185e84e2454f&newForm=true'
      this.router.navigateByUrl(window['eventFormRedirect'])
      // Fix for double-submit of this form clearing eventFormRedirect.
      if (!this.newForm) {
        window['eventFormRedirect'] = ''
      }
    } else if (this.returnUrl) {
      // Return to the view the form was launched from (e.g. behavior-check),
      // preserving the class context so it restores the right roster.
      this.router.navigate([this.returnUrl], { queryParams: { classId: this.classId } });
    } else {
      this.router.navigate([url]);
    }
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
    // Fire it.
    this.throttledSaveFiring = true
    try {
      await this.saveResponse(response)
    } finally {
      // Always clear, or the next save waits on this flag forever.
      this.throttledSaveFiring = false
    }
  }
  
  async saveResponse(state) {
    let stateDoc = {}
    stateDoc = await this.tangyFormService.getResponse(state._id)
    if (stateDoc && stateDoc['complete'] && state.complete && stateDoc['form'] && !stateDoc['form'].hasSummary) {
      // Since what is in the database is complete, and it's still complete, and it doesn't have 
      // a summary where they might add some input, don't save! They are probably reviewing data.
    } else {
      if (!stateDoc) {
        let r = await this.tangyFormService.saveResponse(state)
        stateDoc = await this.tangyFormService.getResponse(state._id)
      }
      await this.tangyFormService.saveResponse({
        ...state,
        _rev: stateDoc['_rev']
      })
    }
    // Write the eval-log row on the save path (the change feed alone can miss); row ids are
    // deterministic so both producers upsert the same row.
    // Read the SAVED revision (a stale `_rev` gives a 409) and never let logging fail a save.
    try {
      const saved = await this.tangyFormService.getResponse(state._id)
      if (saved) { await this.teach.handleEvalLogChange(saved) }
    } catch (e) { console.warn('Teach eval log: logging the saved response failed: ' + (e && e.message)) }
    this.response = state
    this.$saved.next(state)
  }

  async archiveStudent(studentId) {
    // let studentId = studentId
    console.log('Archiving student:' + studentId);
    const deleteConfirmed = confirm(_TRANSLATE('Delete this student?'));
    if (deleteConfirmed) {
      try {
        const responses = await this.teach.getResponsesByStudentId(studentId);
        for (const response of responses as any[] ) {
          markArchived(response.doc);
          const lastModified = Date.now();
          response.doc.lastModified = lastModified;
          const archiveResult = await this.teach.saveClassResponse(response.doc);
          console.log('archiveResult: ' + archiveResult);
        }
        await this.teach.archiveDoc(studentId);
      } catch (e) {
        console.error('Error deleting student', e);
        alert(_TRANSLATE('Error saving. Please try again.'));
        return false;
      }
      // Leave only once the archive has landed (the button no longer navigates on its own).
      this.router.navigate(['dashboard']);
      return true;
    }
  }

  /** Close the Actions dialog. */
  closeActions() {
    this.actionsOpen = false;
    this.ref.detectChanges();
  }

  /** Open the Actions dialog with the leave reasons and the learner's current leave from this class. */
  async openActions() {
    try { this.leaveReasons = await this.teach.getLeaveReasons(); } catch (e) { this.leaveReasons = []; }
    this.leaveReason = this.leaveReasons.length ? this.leaveReasons[0].id : '';
    try { this.leave = await this.teach.getLeave(this.studentId, this.classId); } catch (e) { this.leave = null; }
    this.actionsOpen = true;
    this.ref.detectChanges();
  }

  /**
   * Pick the leave reason in the dialog.
   * @param id a reason id
   */
  pickLeaveReason(id: string) {
    this.leaveReason = id;
    this.ref.detectChanges();
  }

  /**
   * Record that the learner leaves this class.
   * @param effectiveDate last day in class, YYYY-MM-DD
   * @param note optional note
   */
  async markLeft(effectiveDate: string, note: string) {
    if (!effectiveDate || effectiveDate > this.today) { alert(_TRANSLATE('Pick a date that is not in the future.')); return; }
    const reason = this.leaveReasons.find(r => r.id === this.leaveReason);
    if (!reason) { return; }
    this.actionBusy = true;
    this.ref.detectChanges();
    try {
      await this.teach.leaveClass({ studentId: this.studentId, classId: this.classId, reason: reason.id, effectiveDate, note: (note || '').trim() });
      this.leave = { reason: reason.id, label: reason.label, effectiveDate, note: (note || '').trim() };
    } catch (e) {
      console.error('Error saving the leave', e);
      alert(_TRANSLATE('Error saving. Please try again.'));
    }
    this.actionBusy = false;
    this.ref.detectChanges();
  }

  /** Undo the learner's leave from this class. */
  async undoLeave() {
    this.actionBusy = true;
    this.ref.detectChanges();
    try {
      await this.teach.undoLeave({ studentId: this.studentId, classId: this.classId });
      this.leave = null;
    } catch (e) {
      console.error('Error undoing the leave', e);
      alert(_TRANSLATE('Error saving. Please try again.'));
    }
    this.actionBusy = false;
    this.ref.detectChanges();
  }

  enableEditing(studentId, classId, event) {
    const container = this.formPlayer.container.nativeElement;
    const formEl = container.querySelector('tangy-form');
    formEl.disableItemReadOnly();
  }

}
