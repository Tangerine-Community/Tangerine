import { Component, ElementRef, OnInit, ViewChild } from '@angular/core';
import {
  StatusConfig, applyStatus, followUpsFor, missingRequired, returnReasonFields, statusOfRow, statusRole,
  withReturnReason, answerOf, toElementValue, reasonToAdd
} from "../../_services/attendance-rules";
import {DateTime} from "luxon";
import {_TRANSLATE} from "../../../shared/translation-marker";
import {Router, ActivatedRoute} from "@angular/router";
import { TangySnackbarService } from 'src/app/shared/_services/tangy-snackbar.service';
import { TeachApiService } from "../../_services/teach-api.service";
import { dateAccess } from "../../_services/attendance-date";

/**
 * Attendance screen — migrated to consume ONLY the TeachApiService facade
 * (strict re-export): getAttendance returns the date-scoped list, register (or
 * the `pending` fields to build one), 30-day history + thresholds;
 * buildAttendanceRegister/saveAttendance persist it. Date/period come from the
 * class-header via (dateChanged)/(periodChanged).
 */
@Component({
  standalone: false,
  selector: 'app-attendance-check',
  templateUrl: './attendance-check.component.html',
  styleUrls: ['./attendance-check.component.css']
})
export class AttendanceCheckComponent implements OnInit {

  attendanceList: any[] = []
  register: any
  pending: any = null
  selectedPeriod = ''
  wizardActive = false;
  reportLocaltime = '';
  /** The attendance form's status options + follow-ups; null = Present / Absent only. */
  statusConfig: StatusConfig | null = null;
  /** The open follow-up dialog: the row, the tapped status, its questions, the return-reason run. */
  followUp: { element: any; status: string; title: string; items: { name: string; html: string; tag: string }[];
    run: any[]; missing: string[]; reasonOnly?: boolean } | null = null;
  /** Each learner's missed sessions immediately before this register, for the "Add reason" link. */
  runs: { [id: string]: any[] } = {};
  @ViewChild('followUpBody') followUpBody: ElementRef;
  selectedGradeId = '';
  readonly statusOfRow = statusOfRow;
  readonly statusRole = statusRole;

  attendancePrimaryThreshold = 80;
  attendanceSecondaryThreshold = 70;

  // Confirm dialog (shown when no record exists for the chosen date)
  showConfirmDialog = false;
  confirmReportDate: Date = new Date();
  editableAttendanceDate = true;
  /** Set when the chosen day may not be opened at all; empty otherwise. */
  dateRefusedMessage = '';
  /** A past day read back under a fixed date: shown, but not editable. */
  readOnlyDate = false;
  reportDate: Date = new Date();

  studentHistoryMap: { [studentId: string]: { statusList: string[], overallPercentage: number } } = {};

  constructor(
    private teach: TeachApiService,
    private router: Router,
    private route: ActivatedRoute,
    private tangySnackbarService: TangySnackbarService,
  ) { }

  get filteredAttendanceList() {
    if (!this.attendanceList) return [];
    if (!this.selectedGradeId) return this.attendanceList;
    return this.attendanceList.filter(student => {
      const studentGrade = student['grade'] || student['Grade'] || '';
      return studentGrade
        ? studentGrade.toString().toLowerCase().includes(this.selectedGradeId.toLowerCase())
        : true;
    });
  }

  async ngOnInit(): Promise<void> {
    this.route.queryParams.subscribe(params => {
      this.selectedGradeId = params['grade'] || '';
    });
    await this.load(new Date());
  }

  /** (Re)load attendance for a target date in the current class/subject context. */
  private async load(targetDate: Date): Promise<void> {
    const ctx = await this.teach.getContext();
    if (!ctx.classId || !ctx.curriculumId) { return; }
    this.reportDate = targetDate;
    const iso = DateTime.fromJSDate(targetDate).toISODate();
    const a = await this.teach.getAttendance(ctx.classId, ctx.curriculumId, iso);

    this.attendanceList = a.list;
    this.studentHistoryMap = a.history || {};
    this.attendancePrimaryThreshold = a.primaryThreshold;
    this.attendanceSecondaryThreshold = a.secondaryThreshold;
    this.statusConfig = a.statusConfig || null;
    this.editableAttendanceDate = a.editableAttendanceDate;
    this.reportLocaltime = DateTime.fromISO(a.reportDate).toLocaleString(DateTime.DATE_FULL);

    // Owner 2026-11-06: never a future date; with a fixed date a past day opens only when its
    // register exists, and then read-only.
    const access = dateAccess({
      day: iso,
      today: DateTime.local().toISODate(),
      editable: this.editableAttendanceDate,
      hasRegister: !!a.register
    });
    this.dateRefusedMessage = access.ok ? '' : (access.message || '');
    this.readOnlyDate = access.readOnly;
    this.runs = {};
    if (this.statusConfig && returnReasonFields(this.statusConfig).length && !access.readOnly && access.ok) {
      try { this.runs = await this.teach.getReturnRuns(ctx.classId, ctx.curriculumId, a.list.map((s: any) => s.id), iso); }
      catch (e) { this.runs = {}; }
    }

    if (a.register) {
      this.register = a.register;
      this.selectedPeriod = a.register.period;
      this.pending = null;
      this.showConfirmDialog = false;
    } else {
      this.register = null;
      this.pending = a.pending;
      this.confirmReportDate = targetDate;
      this.showConfirmDialog = access.mayBegin;
    }
  }

  /** Reload when the class/subject is changed from the class-header. */
  async onSelectionChanged(): Promise<void> {
    await this.load(this.reportDate);
  }

  onDateChange(newDate: string) {
    if (newDate) { this.load(DateTime.fromISO(newDate).toJSDate()); }
  }

  onConfirmDateChange(event: any) {
    // Picking a different date in the dialog reloads for that date (regenerates
    // the pending register id), keeping the dialog in sync.
    if (event?.value) { this.load(new Date(event.value)); }
  }

  async confirmAttendanceRecord() {
    this.showConfirmDialog = false;
    // A view-only date starts nothing, even if the dialog is reached some other way.
    if (this.readOnlyDate) { return; }
    this.register = this.teach.buildAttendanceRegister(this.pending, this.attendanceList, this.selectedPeriod || '');
    await this.teach.saveAttendance(this.register);
    this.tangySnackbarService.showText(_TRANSLATE('Saved'));
    await this.refreshHistory();
  }

  /** Recompute the 30-day history strip + overall % so a just-saved status is
   *  reflected immediately (without rebuilding the whole list). */
  private async refreshHistory(): Promise<void> {
    const ctx = await this.teach.getContext();
    if (!ctx.classId || !ctx.curriculumId) { return; }
    const iso = DateTime.fromJSDate(this.reportDate).toISODate();
    const a = await this.teach.getAttendance(ctx.classId, ctx.curriculumId, iso);
    this.studentHistoryMap = a.history || {};
  }

  cancelAttendanceRecord() {
    this.showConfirmDialog = false;
    this.router.navigate(['/attendance-dashboard/']);
  }

  async onPeriodChange($event) {
    // A view-only date is a record being read, not a register being edited.
    if (this.readOnlyDate) { return; }
    const period = $event.value;
    if (this.register) {
      this.register.period = period;
      this.selectedPeriod = period;
      await this.teach.saveAttendance(this.register);
    }
  }

  async toggleAttendance(currentStatus, student) {
    // A past day read back under a fixed date is a record, not a register to mark.
    if (this.readOnlyDate) { return; }
    // No status input on the attendance form: Present / Absent only.
    this.replaceRow(student, applyStatus(student, currentStatus == 'present' ? 'absent' : 'present', {}, null));
    await this.saveRegister();
  }

  /** A tap on a status option of the attendance form. Asks its follow-ups first, if it has any. */
  async selectStatus(element: any, status: string) {
    if (this.readOnlyDate || !this.statusConfig) { return; }
    let run: any[] = [];
    if (statusRole(status) === 'present' && returnReasonFields(this.statusConfig).length) {
      const ctx = await this.teach.getContext();
      run = await this.teach.getReturnRun(ctx.classId, ctx.curriculumId, element.id, this.registerDate());
      this.runs[element.id] = run;
    }
    const asked = followUpsFor(status, this.statusConfig, { missed: run.length });
    if (!asked.length) {
      this.replaceRow(element, applyStatus(element, status, {}, this.statusConfig, { missed: run.length }));
      return this.saveRegister();
    }
    const option = this.statusConfig.options.find(o => o.value === status);
    this.followUp = {
      element, status, run, missing: [],
      title: (option && option.label) || status,
      items: this.dialogItems(asked),
    };
    setTimeout(() => this.mountFollowUp());
  }

  /** "Add reason" shows on a learner back from missed sessions whose return reason is not yet given. */
  canAddReason(element: any): boolean {
    return !this.readOnlyDate && reasonToAdd(element, this.statusConfig, this.runs[element.id] || []).length > 0;
  }

  /** Ask only the return reason; Save keeps the learner's present status and their other answers. */
  addReason(element: any) {
    if (!this.canAddReason(element)) { return; }
    const run = this.runs[element.id];
    this.followUp = {
      element, run, missing: [], reasonOnly: true,
      status: statusOfRow(element, this.statusConfig),
      title: _TRANSLATE('Add reason'),
      items: this.dialogItems(reasonToAdd(element, this.statusConfig, run)),
    };
    setTimeout(() => this.mountFollowUp());
  }

  /** Save the dialog: answers from the mounted inputs (a test may pass them). Required ones stay open. */
  async saveFollowUp(answers: any = this.collectAnswers()) {
    const fu = this.followUp;
    if (!fu) { return; }
    const asked = fu.reasonOnly ? reasonToAdd(fu.element, this.statusConfig, fu.run)
      : followUpsFor(fu.status, this.statusConfig, { missed: fu.run.length });
    fu.missing = missingRequired(asked, answers);
    if (fu.missing.length) { return; }
    // A reason-only save keeps the row's own answers to the present status's other questions.
    if (fu.reasonOnly) { answers = Object.assign({}, fu.element, answers); }
    let next = applyStatus(fu.element, fu.status, answers, this.statusConfig, { missed: fu.run.length });
    for (const field of returnReasonFields(this.statusConfig)) {
      if (asked.some(f => f.name === field)) {
        next = withReturnReason(next, field, answers[field], fu.run);
        await this.teach.saveReturnReason(fu.run, fu.element.id, field, answers[field]);
      }
    }
    this.followUp = null;
    this.replaceRow(fu.element, next);
    await this.saveRegister();
  }

  cancelFollowUp() { this.followUp = null; }

  // show-if is the form's business: the dialog already decided what shows.
  private dialogItems(asked: { name: string; html: string }[]) {
    return asked.map(f => {
      const html = f.html.replace(/\sshow-if\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
      return { name: f.name, html, tag: ((/^<([\w-]+)/.exec(html) || [])[1] || '') };
    });
  }

  private registerDate(): string {
    return (this.register && this.register.reportDate) || (this.pending && this.pending.reportDate)
      || DateTime.fromJSDate(this.reportDate).toISODate();
  }

  /** Mount the form's own inputs (registered tangy elements), prefilled from the row. */
  private mountFollowUp() {
    const host: HTMLElement = this.followUpBody && this.followUpBody.nativeElement;
    if (!host || !this.followUp) { return; }
    host.innerHTML = '';
    this.followUp.items.forEach(i => {
      const box = document.createElement('div');
      box.className = 'ch-follow-up-q';
      box.setAttribute('data-name', i.name);
      box.innerHTML = i.html;
      host.appendChild(box);
      const node: any = box.firstElementChild;
      const stored = this.followUp.element[i.name];
      if (node && stored !== undefined) { node.value = toElementValue(i.tag, stored, i.html); }
    });
  }

  private collectAnswers(): any {
    const answers: any = {};
    const host: HTMLElement = this.followUpBody && this.followUpBody.nativeElement;
    if (!host || !this.followUp) { return answers; }
    this.followUp.items.forEach(i => {
      const node: any = host.querySelector(`[data-name="${i.name}"]`)?.firstElementChild;
      if (node) { answers[i.name] = answerOf(i.tag, node.value); }
    });
    return answers;
  }

  /** Swap a row's content in place, so the list the template renders keeps its objects. */
  private replaceRow(element: any, next: any) {
    Object.keys(element).forEach(k => { if (!(k in next)) { delete element[k]; } });
    Object.assign(element, next);
  }

  private async saveRegister() {
    if (!this.register && this.pending) {
      this.register = this.teach.buildAttendanceRegister(this.pending, this.attendanceList, this.selectedPeriod || '');
    }
    this.register.attendanceList = this.attendanceList;
    await this.teach.saveAttendance(this.register);
    this.tangySnackbarService.showText(_TRANSLATE('Saved'));
    await this.refreshHistory();
  }

  /** View the student's registration record (read-only). */
  selectStudentName(column) {
    this.teach.openStudentRecord(column.classId, column.id);
  }
}
