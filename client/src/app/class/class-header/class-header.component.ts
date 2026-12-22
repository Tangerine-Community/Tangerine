import { Component, OnInit, OnDestroy, Input, Output, EventEmitter } from '@angular/core';
import { Router, ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { TeachApiService } from '../_services/teach-api.service';
import { AppConfigService } from '../../shared/_services/app-config.service';
import { DateTime } from 'luxon';
import { streamKey } from '../_services/grade-streams';

/**
 * Unified class header. Two modes:
 *
 *  (1) WIZARD  — a full-screen, step-by-step picker shown when no context is
 *      chosen yet: Grade → Class/group → Subject. Each step is a card with the
 *      list of options; every step after the first has a Back arrow. Selecting a
 *      subject lands the teacher in the view.
 *
 *  (2) SELECTED — a compact toolbar shown once a subject is chosen: a Back arrow
 *      (returns to subject selection), the class/subject title, the report date,
 *      the period, a settings (cog) menu, and the nav hub
 *      (Curriculum / Attendance / Behavior / Scores).
 *
 * Data model: a "class" is a class-registration response identified by its
 * `grade`; multiple classes can share a grade, distinguished by `class_name`.
 * Subjects come from the selected class's own `curriculum` input (legacy).
 *
 * NOTE on shared attendance: `ignoreCurriculumsForTracking` ("Share attendance
 * and behaviour tracking across curriculums?") means attendance is taken ONCE
 * for the class rather than per subject. It does NOT remove subject selection —
 * curriculum/scores/behavior are still evaluated per subject — so the Subject
 * step is always shown.
 */
@Component({
  standalone: false,
  selector: 'app-class-header',
  templateUrl: './class-header.component.html',
  styleUrls: ['./class-header.component.css']
})
export class ClassHeaderComponent implements OnInit, OnDestroy {

  @Input() activeView: 'curriculum' | 'attendance' | 'behavior' | 'scores' | 'dashboard' = 'curriculum';
  @Output() classChanged = new EventEmitter<any>();
  @Output() curriculumChanged = new EventEmitter<any>();
  @Output() periodChanged = new EventEmitter<string>();
  @Output() dateChanged = new EventEmitter<string>();
  /** Emits true while the selection wizard is showing, false once a view is open.
   *  Parent views use this to hide their content (roster/lists) behind the wizard. */
  @Output() wizardStateChanged = new EventEmitter<boolean>();

  enabledClasses: any[] = [];

  // Wizard state
  wizardStep: 'grade' | 'class' | 'subject' | 'done' = 'grade';

  // Grade → Class → Subject chain
  grades: Array<{ id: string, label: string, stream: string }> = [];
  selectedGradeId = '';
  selectedGradeLabel = '';
  classesInGrade: Array<{ id: string, label: string, index: number, doc: any }> = [];
  selectedClassId = '';
  selectedClassIndex = -1;
  selectedClass: any = null;          // the class-registration response doc
  classTitle = '';                    // grade label (from getClassTitle)
  selectedClassName = '';             // class_name (with school fallbacks)
  ignoreCurriculumsForTracking = false;

  // Subjects (legacy per-class curriculum)
  currArray: any[] = [];
  selectedCurriculumId = '';

  // Subtasks (sections of the active curriculum)
  formList: any[] = [];
  selectedSubtaskId = '';

  // Period / Date
  periods: string[] = [];
  selectedPeriod = '';
  reportDate: string;
  reportLocaltime: string;
  editableAttendanceDate = true;

  // Config flags. Attendance/Behavior/Scores are independently toggleable
  // (teachProperties.use{Attendance,Behavior,Scores}Feature). Behavior/Scores
  // fall back to the attendance flag when unset, so existing groups that only
  // set useAttendanceFeature keep all three until they opt out explicitly.
  useAttendanceFeature = false;
  useBehaviorFeature = false;
  useScoresFeature = false;
  // The Attendance Dashboard aggregates historical attendance, behavior and
  // score info, so it shows whenever ANY of the three features is on.
  showAttendanceDashboard = false;
  linkToDashboardUrl = false;
  // In a custom-app group the whole Teach shell (Curriculum/Attendance/Behavior/
  // Scores/Dashboard) is recoded in the custom app; the core class-header (still
  // shown on Reports screens) must route its nav hub back to /custom-app.
  isCustomApp = false;

  // Offline
  isOffline = false;

  classRegistrationParams = { curriculum: 'class-registration' };
  studentRegistrationCurriculum = 'student-registration';

  private queryParamsSubscription: Subscription;
  private restoring = false;

  constructor(
    private teach: TeachApiService,
    private appConfigService: AppConfigService,
    private router: Router,
    private route: ActivatedRoute
  ) {}

  /** Nothing downstream is usable until a class is explicitly chosen. */
  get isClassSelected(): boolean {
    return !!this.selectedClass && !!this.selectedClassId;
  }

  /** The wizard is showing whenever we are not in the 'done' (selected) mode. */
  get inWizard(): boolean {
    return this.wizardStep !== 'done';
  }

  /** Set the wizard step and notify the parent view of the wizard's visibility. */
  private setStep(step: 'grade' | 'class' | 'subject' | 'done') {
    this.wizardStep = step;
    this.wizardStateChanged.emit(this.inWizard);
  }

  /** A class has subjects to choose from. (Independent of shared-attendance.) */
  get hasSubjects(): boolean {
    return !!this.currArray && this.currArray.length > 0;
  }

  get selectedCurriculumLabel(): string {
    const found = (this.currArray || []).find(c => c.id === this.selectedCurriculumId);
    return found ? found.label : '';
  }

  /** Consistent page name for the subheader, derived from the active view. */
  get pageLabel(): string {
    switch (this.activeView) {
      case 'attendance': return 'Attendance';
      case 'behavior':   return 'Behavior';
      case 'scores':     return 'Scores';
      case 'dashboard':  return 'Summary';
      default:           return 'Curriculum';
    }
  }

  /** Only attendance/behavior views are date-scoped. */
  get showDate(): boolean {
    return this.activeView === 'attendance' || this.activeView === 'behavior';
  }

  /** Only attendance reacts to date changes (it binds dateChanged). A group that fixes the
   *  date keeps the picker (owner 2026-11-06): it may still look back at a day whose register
   *  exists, which attendance-check then opens read-only. */
  get dateEditable(): boolean {
    return this.activeView === 'attendance';
  }

  /** No future dates, whatever the group setting is. */
  get maxDate(): string {
    return DateTime.local().toISODate();
  }

  async ngOnInit(): Promise<void> {
    this.isOffline = !navigator.onLine;
    window.addEventListener('online', () => (this.isOffline = false));
    window.addEventListener('offline', () => (this.isOffline = true));

    const appConfig = await this.appConfigService.getAppConfig();
    const tp: any = appConfig.teachProperties || {};
    this.useAttendanceFeature = tp.useAttendanceFeature || false;
    this.useBehaviorFeature = tp.useBehaviorFeature === undefined ? this.useAttendanceFeature : tp.useBehaviorFeature;
    this.useScoresFeature = tp.useScoresFeature === undefined ? this.useAttendanceFeature : tp.useScoresFeature;
    this.showAttendanceDashboard = this.useAttendanceFeature || this.useBehaviorFeature || this.useScoresFeature;
    this.editableAttendanceDate = appConfig.teachProperties?.editableAttendanceDate !== false;
    this.linkToDashboardUrl = appConfig.homeUrl === 'dashboard';
    this.isCustomApp = appConfig.homeUrl === 'custom-app';

    this.reportDate = DateTime.local().toISODate();
    this.reportLocaltime = DateTime.now().toLocaleString(DateTime.DATE_FULL);

    this.enabledClasses = await this.teach.getEnabledClasses(true);
    this.grades = await this.teach.listGradeStreams();

    this.queryParamsSubscription = this.route.queryParams.subscribe(async (params) => {
      await this.restoreSelection(params);
    });

    // Let the parent view know the wizard's initial visibility.
    this.wizardStateChanged.emit(this.inWizard);
  }

  /** Restores the class, subject and subtask named in the URL, else the saved class. Never picks a class itself. */
  private async restoreSelection(params: any) {
    if (this.restoring) { return; }
    this.restoring = true;
    try {
      const classId = params['classId'] || (await this.teach.getContext()).classId;
      const row = this.enabledClasses.find(k => k.id === classId);
      if (!row) { return; }
      await this.setGrade(this.teach.getGradeId(row.doc), row.doc && row.doc.stream);
      const curriculumId = params['curriculumId'] || null;
      const itemId = params['currentItemId'] || null;
      if (!this.selectedClass || this.selectedClassId !== row.id) {
        await this.applyClass(row.id, curriculumId, itemId, false);
      } else if (curriculumId && curriculumId !== this.selectedCurriculumId) {
        await this.applySubject(curriculumId, false);
      }
      if (this.selectedClass) { this.setStep(this.hasSubjects && !this.selectedCurriculumId ? 'subject' : 'done'); }
    } finally {
      this.restoring = false;
    }
  }

  /**
   * Selects a grade choice and loads its classes.
   * @param stream the choice's stream; a one-stream grade matches any stream
   */
  private async setGrade(gradeId: string, stream?: string) {
    this.selectedGradeId = gradeId;
    const same = this.grades.filter(x => x.id === gradeId);
    const g = same.find(x => x.stream === streamKey(stream)) || same[0];
    this.selectedGradeLabel = g ? g.label : '';
    this.classesInGrade = await this.teach.listClasses(gradeId, stream);
  }

  private resetDownstreamOfGrade() {
    this.selectedClassId = '';
    this.selectedClassIndex = -1;
    this.selectedClass = null;
    this.currArray = [];
    this.selectedCurriculumId = '';
    this.formList = [];
    this.selectedSubtaskId = '';
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Wizard navigation
  // ──────────────────────────────────────────────────────────────────────────

  /** Step 1 → pick a grade. */
  async onSelectGrade(gradeId: string, stream?: string) {
    await this.setGrade(gradeId, stream);
    this.resetDownstreamOfGrade();
    if (this.classesInGrade.length === 1) {
      await this.onSelectClass(this.classesInGrade[0].id);
    } else {
      this.setStep('class');
    }
  }

  /** Step 2 → pick a class within the grade. */
  async onSelectClass(classId: string) {
    const entry = this.classesInGrade.find(c => c.id === classId);
    if (!entry) { return; }
    await this.applyClass(entry.id, null, null, true);
    this.setStep(this.currArray.length > 1 ? 'subject' : 'done');
  }

  /** Step 3 → pick a subject (curriculum), then enter the view. */
  async onSelectSubject(curriculumId: string) {
    await this.applySubject(curriculumId, true);
    this.setStep('done');
  }

  /** Back arrows inside the wizard. */
  backToGrade() { this.setStep('grade'); }
  backToClass() { this.setStep('class'); }

  /** Selected-mode back arrow → reopen the subject picker (or class if none). */
  reopenSelector() {
    this.setStep(this.hasSubjects ? 'subject' : 'class');
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Apply selection (shared by wizard + restore)
  // ──────────────────────────────────────────────────────────────────────────

  private async applyClass(classId: string, curriculumId: string | null, itemId: string | null, navigate: boolean) {
    const index = this.enabledClasses.findIndex(k => k.id === classId);
    if (index < 0) { return; }
    const currentClass = this.enabledClasses[index].doc; // the class-registration response doc
    this.selectedClassIndex = index;
    this.selectedClassId = classId;
    this.selectedClass = currentClass;
    this.classTitle = this.teach.getGradeLabel(currentClass);
    this.selectedClassName = this.teach.getClassLabel(currentClass);
    this.ignoreCurriculumsForTracking = this.teach.getField(currentClass, 'ignoreCurriculumsForTracking');

    this.periods = this.teach.getOptions('period', currentClass);
    if (this.periods.length > 0 && !this.selectedPeriod) { this.selectedPeriod = this.periods[0]; }

    this.currArray = await this.teach.listSubjects(classId);
    await this.teach.setCurrentClass(classId);
    if (curriculumId) { await this.teach.setCurrentSubject(curriculumId); }
    if (itemId) { await this.teach.setCurrentSubtask(itemId); }
    this.selectedCurriculumId = (await this.teach.getContext()).curriculumId;

    await this.populateSubtasks(this.selectedCurriculumId);
    this.classChanged.emit(currentClass);
    if (navigate) { this.syncQueryParams(); }
  }

  private async applySubject(curriculumId: string, navigate: boolean) {
    this.selectedCurriculumId = (await this.teach.setCurrentSubject(curriculumId)) ? curriculumId : '';
    await this.populateSubtasks(this.selectedCurriculumId);
    this.curriculumChanged.emit({ curriculumId: this.selectedCurriculumId });
    if (navigate) { this.syncQueryParams(); }
  }

  async populateSubtasks(curriculumId: string) {
    if (!curriculumId) { this.formList = []; this.selectedSubtaskId = ''; return; }
    this.formList = await this.teach.listSubtasks(this.selectedClassId, curriculumId);
    const saved = (await this.teach.getContext()).subtaskId;
    if (saved && this.formList.some(f => f.id === saved)) {
      this.selectedSubtaskId = saved;
    } else if (this.formList.length > 0) {
      this.selectedSubtaskId = this.formList[0].id;
      await this.teach.setCurrentSubtask(this.selectedSubtaskId);
    } else {
      this.selectedSubtaskId = '';
    }
  }

  onPeriodChange(period: string) {
    this.selectedPeriod = period;
    this.periodChanged.emit(period);
  }

  onDateChange(event: any) {
    const dateValue = event?.value || event?.target?.value;
    if (dateValue) {
      this.reportDate = DateTime.fromJSDate(new Date(dateValue)).toISODate();
      this.reportLocaltime = DateTime.fromJSDate(new Date(dateValue)).toLocaleString(DateTime.DATE_FULL);
      this.dateChanged.emit(this.reportDate);
    }
  }

  navigateTo(view: string) {
    if (!this.isClassSelected) { return; }
    // Custom-app groups: Curriculum/Attendance/Behavior/Scores/Dashboard are all
    // recoded in the custom app now. Only shared FORMS and Reports remain core, and
    // those aren't reached through this nav hub — so send every hub target back to
    // the custom app; the user never lands on the generic interface.
    if (this.isCustomApp) {
      this.router.navigate(['/custom-app']);
      return;
    }
    this.router.navigate(['/' + view + '/'], { queryParams: this.buildParams() });
  }

  private buildParams() {
    const q: any = {};
    if (this.selectedGradeId) { q.grade = this.selectedGradeId; }
    if (this.selectedClassId) { q.classId = this.selectedClassId; }
    if (this.selectedClassIndex >= 0) { q.classIndex = this.selectedClassIndex; }
    q.curriculumId = this.selectedCurriculumId || null;
    q.currentItemId = this.selectedSubtaskId || null;
    return q;
  }

  private syncQueryParams() {
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: this.buildParams(),
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  ngOnDestroy() {
    if (this.queryParamsSubscription) { this.queryParamsSubscription.unsubscribe(); }
  }
}
