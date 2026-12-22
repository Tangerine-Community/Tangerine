import { markArchived } from '../../shared/_services/is-archived';
import { UserService } from 'src/app/shared/_services/user.service';
import {Component, ElementRef, OnInit, ViewChild} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {TeachApiService} from '../_services/teach-api.service';
import {PageEvent} from '@angular/material/paginator';
import {ActivatedRoute, Router} from '@angular/router';
import {_TRANSLATE} from '../../shared/translation-marker';
import {ClassUtils} from '../class-utils';
import {ClassGroupingReport} from '../reports/student-grouping-report/class-grouping-report';
import {TangyFormService} from '../../tangy-forms/tangy-form.service';
import { TangyFormsInfoService } from 'src/app/tangy-forms/tangy-forms-info-service';
import { TangyFormResponse } from 'src/app/tangy-forms/tangy-form-response.class';
import { AppConfigService } from '../../shared/_services/app-config.service';
import { RepeatSettings } from '../_services/repeat-sittings';

export interface StudentResult {
  id: string;
  name: string;
  forms: any;
}
export interface StudentResponse {
  id: string;
  formId: string;
  columns: any;
}

@Component({
  standalone: false,
  selector: 'app-dashboard',
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css']
})
export class DashboardComponent implements OnInit {

  
  classes; students; 
  enabledClasses; // filter out classes that have the 'archive' property.
  currentClassId; currentClassIndex;
  currentItemId; curriculumId;
  selectedClass; selectedCurriculum;
  wizardActive = false; // true while the class-header selection wizard is showing

  curriculumFormsList;  // list of all curriculum forms
  curriculumForms;  // a subset of curriculumFormsList
  allStudentResults: StudentResult[];
  formColumns: string[] = [];
  formIds: string[] = [];
  formList: any[] = []; // used for the Dashboard user interface - creates Class grouping list
  formColumnsDS;

  // length = 10;
  pageLength = 10;
  pageSize = 5;
  pageIndex = 0;
  pageStart = 0;
  pageSizeOptions: number[] = [5, 10, 15, 100];
  reportsMenu;
  groupingMenu;
  studentRegistrationCurriculum = 'student-registration';
  classRegistrationParams = {
    curriculum: 'class-registration'
  };
  isLoading;

  pageEvent: PageEvent;
  curriculum; // object that contains name and value of curriculum.
  currArray: any[]; // array of curriculums in a class.
  classUtils = new ClassUtils();
  private loadSeq = 0;
  classGroupReport: ClassGroupingReport;
  displayClassGroupReport = false;
  feedbackViewInited = false;
  classTitle: string;
  getValue: (variableName, response) => any;

  // New fields for filter and dialog
  selectedGradeId = '';
  selectedSubjectId = '';
  stickySubtaskId = '';
  activeStudentForDialog: any = null;
  selectedDialogSubtaskId = '';
  scoringPrimaryThreshold = 70;
  scoringSecondaryThreshold = 60;
  
  @ViewChild('container', {static: true}) container: ElementRef;

  constructor(
    private teach: TeachApiService,
    private router: Router,
    private tangyFormsInfoService: TangyFormsInfoService,
    private route: ActivatedRoute,
    private appConfigService: AppConfigService
  ) { }

  getClassTitle(classResponse: TangyFormResponse) {
    return this.teach.getClassTitle(classResponse);
  }

  async ngOnInit() {
    (<any>window).Tangy = {};
    await this.teach.initForms();
    this.classes = await this.getMyClasses();
    this.getValue = this.teach.getValue;

    // Load config thresholds
    const appConfig = await this.appConfigService.getAppConfig();
    this.scoringPrimaryThreshold = appConfig.teachProperties?.scoringPrimaryThreshold ?? 70;
    this.scoringSecondaryThreshold = appConfig.teachProperties?.scoringSecondaryThreshold ?? 60;

    this.route.queryParams.subscribe(params => {
      this.selectedGradeId = params['grade'] || '';
      this.selectedSubjectId = params['subject'] || '';
    });
  }

  /** Shows the class, subject and subtask the facade holds. A load overtaken by a newer one is dropped. */
  async load() {
    const seq = ++this.loadSeq;
    this.isLoading = true;
    const ctx = await this.teach.getContext();
    const enabledClasses = await this.teach.getEnabledClasses();
    const index = enabledClasses.findIndex(k => k.id === ctx.classId);
    const row = enabledClasses[index];
    const currArray = row ? ((await this.teach.populateCurrentCurriculums(row.doc)) || []) : [];
    const curriculum = currArray.find(c => c.name === ctx.curriculumId) || null;
    let formsList = [];
    let results = [];
    if (curriculum) {
      formsList = (await this.classUtils.createCurriculumFormsList(await this.teach.getCurriculaForms(curriculum.name))) || [];
      results = await this.selectSubTask(row.id, curriculum, formsList);
    }
    if (seq !== this.loadSeq) { return; }
    this.enabledClasses = enabledClasses;
    this.selectedClass = row ? row.doc : null;
    this.classTitle = row ? this.getClassTitle(row.doc) : '';
    this.currentClassIndex = index;
    this.currentClassId = row ? row.id : null;
    this.currArray = currArray;
    this.curriculum = curriculum;
    this.selectedCurriculum = curriculum;
    this.curriculumId = curriculum ? curriculum.name : null;
    this.curriculumFormsList = formsList;
    this.formList = formsList.map(form => ({ title: form.title, id: form.id, classId: row.id, curriculumId: curriculum.name }));
    this.currentItemId = formsList.some(f => f.id === ctx.subtaskId) ? ctx.subtaskId : (formsList[0] ? formsList[0].id : null);
    this.allStudentResults = results;
    this.isLoading = false;
  }

  private async populateFeedback(curriculumId) {
    const subtest = this.curriculumFormsList.filter(obj => {
      return obj.id === this.currentItemId;
    });
    const item = subtest[0];
    const results = await this.getResultsByClass(this.currentClassId, curriculumId, this.curriculumFormsList, item);
    this.classGroupReport = await this.teach.getClassGroupReport(item, this.currentClassId, curriculumId, results);
    if (this.classGroupReport) {
      if (this.classGroupReport.studentsAssessed && this.classGroupReport.classSize) {
        const percentComplete = this.classGroupReport.studentsAssessed / this.classGroupReport.classSize;
        if (percentComplete && percentComplete >= .8) {
          this.displayClassGroupReport = true;
        } else {
          this.displayClassGroupReport = false;
        }
      }

    }
  }

  /**
   * The roster rows of a class for one subject, each with that subject's responses.
   * @param classId the class
   * @param curriculum the subject ({name, label})
   * @param formsList the subject's subtasks
   */
  async selectSubTask(classId: string, curriculum: any, formsList: any[]) {
    const students = await this.getMyStudents(classId);
    // Reads results for every subtask (null item).
    const results = (await this.getResultsByClass(classId, curriculum.name, formsList, null)) || [];
    const studentsResponses = [];
    for (const response of results as any[]) {
      if (response && response.formId) {
        studentsResponses[response.studentId] = { ...(studentsResponses[response.studentId] || {}), [response.formId]: response };
      }
    }
    return this.teach.getAllStudentResults(students, studentsResponses, formsList, curriculum);
  }

  selectReport(reportId) {
    console.log('reportId: ' + reportId);
  }

  /** Populate the querystring with the form info. */
  async selectCheckbox(column, itemId) {
    // let el = this.selection.select(row);
    // this.selection.toggle(column)
    const formsArray = Object.values(column.forms);
    const selectedForm = formsArray.find(input => (input['formId'] === itemId) ? true : false);
    const studentId = column.id;
    const classId = column.classId;
    const selectedFormId = selectedForm['formId'];
    const curriculum = selectedForm['curriculum'];
    const src = selectedForm['src'];
    const title = selectedForm['title'];
    let responseId = null;
    const curriculumResponse = await this.teach.getCurriculumResponse(classId, curriculum, studentId)
    if (curriculumResponse) {
      responseId = curriculumResponse._id
    }
    this.router.navigate(['class-form'], { queryParams:
        { formId: selectedFormId,
          curriculum: curriculum,
          studentId: studentId,
          classId: classId,
          itemId: itemId,
          src: src,
          title: title,
          responseId: responseId }
    });
  }

  /** Populate the querystring with the form info. */
  selectCheckboxResult(column, itemId, event) {
    // let el = this.selection.select(column);
    event.currentTarget.checked = true;
    // this.selection.toggle(column)
    const formsArray = Object.values(column.forms);
    const selectedForm = formsArray.find(input => (input['formId'] === itemId) ? true : false);
    const studentId = column.id;
    const classId = column.classId;
    const selectedFormId = selectedForm['formId'];
    const curriculum = selectedForm['curriculum'];
    const src = selectedForm['src'];
    const title = selectedForm['title'];
    const responseId = selectedForm['response']['_id'];
    this.router.navigate(['class-form'], { queryParams:
        { formId: selectedFormId, curriculum: curriculum, studentId: studentId,
          classId: classId, itemId: selectedFormId, src: src, title:
          title, responseId: responseId }
    });
  }

  /** Navigate to the student registration form */
  selectStudentName(column) {
    const formsArray = Object.values(column.forms);
    const studentId = column.id;
    const classId = column.classId;
    this.router.navigate(['class-form'], { queryParams:
        { curriculum: 'student-registration', studentId: studentId, classId: classId, responseId: studentId, viewRecord: true }
    });
  }

  async archiveStudent(column) {
    const studentId = column.id;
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
        const result = await this.teach.archiveDoc(studentId);
        console.log('result: ' + result);
      } catch (e) {
        console.error('Error deleting student', e);
        alert(_TRANSLATE('Error saving. Please try again.'));
        return false;
      }
    }
  }

  /**
   * Fetch ./assets/${curriculum}/form.html, attach to the container, select all tangy-form-item objects
   * and push into a string array, limited by pageIndex and pageSize
   * @param curriculum
   * @param pageIndex
   * @param pageSize
   * @returns {Promise<any[]>}
   */
  async getCurriculaForms(curriculum, pageIndex, pageSize) {
    try {
      let selectedCurriculumForms, start, end, curriculumForms = [];
      const i = 1;
      if (pageIndex === 0) {
        start = 0;
        end = pageSize;
      } else {
        this.pageLength = Math.max(this.pageLength, 0);
        start = ((pageIndex * pageSize) > this.pageLength) ?
          (Math.ceil(this.pageLength / pageSize) - 1) * pageSize :
          pageIndex * pageSize;
        this.pageStart = start;
        end = Math.min(start + pageSize, this.pageLength);
        console.log( start + 1 + ' - ' + end + '  of  ' + this.pageLength);
      }

      // this only needs to happen once.
      const curriculumFormHtml = await this.teach.getCurriculaForms(curriculum);
      const container = this.container.nativeElement;
      container.innerHTML = curriculumFormHtml;
      const formEl = container.querySelectorAll('tangy-form-item');
      const output = '';
      for (const el of formEl) {
        const attrs = el.attributes;
        const obj = {};
        for (let i = attrs.length - 1; i >= 0; i--) {
          // output = attrs[i].name + "->" + attrs[i].value;
          obj[attrs[i].name] = attrs[i].value;
          // console.log("this.formEl:" + output )
        }
        curriculumForms.push(obj);
      }
      this.curriculumFormsList = curriculumForms;

      this.formList = [];
      let currentClassId;
      const currentClass = this.enabledClasses[this.currentClassIndex];
      if (typeof currentClass !== 'undefined') {
        currentClassId = currentClass.id;
      }
      for (const form of this.curriculumFormsList) {
        const formEl = {
          'title': form.title,
          'id': form.id,
          'classId': currentClassId,
          'curriculumId': curriculum
        };
        this.formList.push(formEl);
      }

      // this.length = this.curriculumFormsList.length
      this.pageLength = this.curriculumFormsList.length;
      selectedCurriculumForms  = curriculumForms.slice(start, end);
      return selectedCurriculumForms;
    } catch (error) {
      console.error(error);
    }
  }

  async getMyClasses() {
    try {
      const classes = await this.teach.listAllClasses();
      // console.log("this.classes:" + JSON.stringify(this.classes))
      return classes;
    } catch (error) {
      console.error(error);
    }
  }

  async getMyStudents(selectedClass: any) {
    try {
      // find which class is selected
      return await this.teach.listStudents(selectedClass);
    } catch (error) {
      console.error(error);
    }
  }

  async getResultsByClass(selectedClass: any, curriculum, forms, item) {
    try {
      // find which class is selected
      return await this.teach.getResultsByClass(selectedClass, curriculum, forms, item);
    } catch (error) {
      console.error(error);
    }
  }

  // ngAfterViewChecked() {
  //   if (!this.feedbackViewInited) {
  //     let el: HTMLElement = document.querySelector(".feedback-example")
  //     if (el) {
  //       el.style.backgroundColor = "lightgoldenrodyellow"
  //       el.style.margin = "1em"
  //       el.style.padding = "1em"
  //       this.feedbackViewInited = true
  //     }
  //     el = document.querySelector(".feedback-assignment")
  //     if (el) {
  //       el.style.backgroundColor = "lightgoldenrodyellow"
  //       el.style.margin = "1em"
  //       el.style.padding = "1em"
  //       this.feedbackViewInited = true
  //     }
  //   }
  // }
  // ── Helpers for student roster & subtask selection ────────────────────
  get filteredStudents() {
    if (!this.allStudentResults) {
      return [];
    }
    let list = this.allStudentResults;
    if (this.selectedGradeId) {
      list = list.filter(student => {
        const studentGrade = student['grade'] || student['Grade'] || '';
        if (studentGrade) {
          return studentGrade.toString().toLowerCase().includes(this.selectedGradeId.toLowerCase());
        }
        return true;
      });
    }
    return list;
  }

  getStudentSectionScores(student: any) {
    const sections = [];
    const response = student.forms[this.currentItemId]?.response;
    
    // Check template in native DOM if parsed
    const container = this.container?.nativeElement;
    const activeFormEl = container ? container.querySelector(`tangy-form-item[id="${this.currentItemId}"]`) : null;
    const scoreInputs = activeFormEl ? activeFormEl.querySelectorAll('[name$="_score"]') : [];
    
    if (scoreInputs.length > 0) {
      scoreInputs.forEach((inputEl: any) => {
        const name = inputEl.getAttribute('name');
        const label = inputEl.getAttribute('label') || name;
        let val = null;
        if (response) {
          val = this.teach.getValue(name, response);
        }
        sections.push({ name, label, value: val });
      });
    } else if (response && response.items) {
      // Fallback
      response.items.forEach(item => {
        if (item && item.inputs) {
          item.inputs.forEach(input => {
            if (input && input.name && input.name.endsWith('_score')) {
              sections.push({ name: input.name, label: input.label || input.name, value: input.value });
            }
          });
        }
      });
    }
    
    // If absolutely no section scores exist, default to a single mock section if they started it
    if (sections.length === 0) {
      sections.push({
        name: 'completed',
        label: 'Completed',
        value: response ? this.scoringPrimaryThreshold : null
      });
    }
    
    return sections;
  }

  getAssessmentStatus(student: any) {
    // Curriculum-level status: counts subtasks with a response, so a partial student reads "In Progress".
    const prog = this.getSubtaskProgress(student);
    if (prog.completed === 0) {
      return { label: 'Not Started', class: 'not-started' };
    } else if (prog.completed === prog.total) {
      return { label: 'Complete', class: 'complete' };
    } else {
      return { label: 'In Progress', class: 'in-progress' };
    }
  }

  getSubtaskProgress(student: any) {
    if (!this.formList || this.formList.length === 0) {
      return { completed: 0, total: 0, percentage: 0 };
    }
    const completed = this.formList.filter(form => !!student.forms[form.id]?.response).length;
    const total = this.formList.length;
    return {
      completed,
      total,
      percentage: (completed / total) * 100
    };
  }

  onStudentTap(student: any) {
    this.activeStudentForDialog = student;
    this.loadStudentLog(student);
    this.loadRepeatSettings();
    const nextIncompleteForm = this.formList.find(form => !student.forms[form.id]?.response);
    
    if (this.stickySubtaskId && this.formList.some(f => f.id === this.stickySubtaskId)) {
      this.selectedDialogSubtaskId = this.stickySubtaskId;
    } else if (nextIncompleteForm) {
      this.selectedDialogSubtaskId = nextIncompleteForm.id;
    } else if (this.formList.length > 0) {
      this.selectedDialogSubtaskId = this.formList[0].id;
    } else {
      this.selectedDialogSubtaskId = '';
    }
  }

  // ── re-sits ─────────────────────────────────────────────────────────────────
  //
  // A form opts in with `repeatable` in forms.json. A completed section then offers "Retest", which
  // saves a new record holding only that section; earlier sittings are listed under it, read only.
  repeatSettings: RepeatSettings = { repeatable: false, maxRepeats: null };

  async loadRepeatSettings() {
    try { this.repeatSettings = await this.teach.getRepeatSettings(this.curriculumId); } catch (e) {
      this.repeatSettings = { repeatable: false, maxRepeats: null };
    }
  }

  /** Every sitting of a section but the latest, oldest first. */
  earlierSittings(response: any): any[] {
    return ((response && response.sittings) || []).slice(0, -1);
  }

  canRetest(response: any): boolean {
    return this.teach.repeatsLeftFor(this.repeatSettings, response) > 0;
  }

  async retest(itemId: string, event: Event) {
    event.stopPropagation();
    const student = this.activeStudentForDialog;
    if (!student) { return; }
    this.activeStudentForDialog = null;
    await this.teach.startRepeat({
      classId: student.classId || this.currentClassId,
      curriculumId: this.curriculumId,
      studentId: student.id,
      subtaskId: itemId,
    });
  }

  sittingDate(sitting: any): string {
    const t = sitting && (sitting.lastModified || sitting.startDatetime);
    const d = new Date(t);
    return t && !isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
  }

  closeSubtaskDialog() {
    this.activeStudentForDialog = null;
    this.studentLogOpen = false;
  }

  // Student log: the child's other subjects, one row per subtask sitting (not a history).
  // Empty is normal: only groups with `teachProperties.evalLog` have it, and the section hides itself.
  studentLog: any[] = [];
  studentLogLoading = false;
  studentLogOpen = false;

  async loadStudentLog(student: any) {
    this.studentLog = [];
    this.studentLogOpen = false;
    const studentId = student && student.id;
    if (!studentId) { return; }
    this.studentLogLoading = true;
    try {
      const rows = await this.teach.getEvalLog({studentId});
      this.studentLog = (rows || []).filter(r => r.curriculumId !== this.curriculumId);
    } catch (e) {
      this.studentLog = [];
    }
    this.studentLogLoading = false;
  }

  toggleStudentLog() {
    this.studentLogOpen = !this.studentLogOpen;
  }

  /** `timestamp` is an ISO string on the row; show the date alone — the time of day
   *  is noise for a history a teacher reads to see WHEN a child was last tested. */
  studentLogDate(row: any): string {
    const d = new Date(row && row.timestamp);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }

  async selectSubtaskAndConfirm(itemId: string) {
    if (!this.activeStudentForDialog || !itemId) return;
    this.selectedDialogSubtaskId = itemId;
    this.stickySubtaskId = itemId;
    await this.confirmDialogSubtask();
  }

  async confirmDialogSubtask() {
    if (!this.activeStudentForDialog || !this.selectedDialogSubtaskId) return;
    
    this.stickySubtaskId = this.selectedDialogSubtaskId;
    
    const student = this.activeStudentForDialog;
    const itemId = this.selectedDialogSubtaskId;
    const formsArray = Object.values(student.forms);
    const selectedForm = formsArray.find(input => (input['formId'] === itemId) ? true : false);
    
    const studentId = student.id;
    const classId = student.classId || this.currentClassId;
    const selectedFormId = selectedForm ? selectedForm['formId'] : itemId;
    const curriculum = selectedForm ? selectedForm['curriculum'] : this.curriculumId;
    const src = selectedForm ? selectedForm['src'] : null;
    const title = selectedForm ? selectedForm['title'] : null;
    
    let responseId = null;
    const response = student.forms[itemId]?.response;
    if (response) {
      responseId = response._id;
    } else {
      const curriculumResponse = await this.teach.getCurriculumResponse(classId, curriculum, studentId);
      if (curriculumResponse) {
        responseId = curriculumResponse._id;
      }
    }
    
    this.activeStudentForDialog = null;
    
    this.router.navigate(['class-form'], { queryParams:
        { formId: selectedFormId,
          curriculum: curriculum,
          studentId: studentId,
          classId: classId,
          itemId: itemId,
          src: src,
          title: title,
          responseId: responseId }
    });
  }

  // ── ClassHeader event handlers ──────────────────────────────────────────
  async onClassChanged(currentClass: any) {
    if (currentClass) { await this.load(); }
  }

  async onCurriculumChanged(event: any) {
    await this.load();
  }
}
