import { isArchived } from '../../shared/_services/is-archived';
import { Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { DashboardService } from './dashboard.service';
import { ClassFormService } from './class-form.service';
import { VariableService } from '../../shared/_services/variable.service';
import { AppConfigService } from '../../shared/_services/app-config.service';
import { ClassUtils } from '../class-utils';
import { TangyFormsInfoService } from 'src/app/tangy-forms/tangy-forms-info-service';
import { DeviceService } from '../../device/services/device.service';
import { _TRANSLATE } from '../../shared/translation-marker';
// THE fold — the same file the server requires, outside `client/` on purpose. See its header: this
// rule existed three times and drifted, and a rule the tablet and the server compute differently
// recreates the device/server divergence the placement log exists to remove. Synchronous by
// contract, so the async lookups are resolved into maps here and handed over as plain functions.
import {
  foldEnrolments, winnersInSetByStudent, destinationInSet, atMs as placementAtMs, DeclaredSet
} from '../../../../../shared/roster/placement-fold';
import {
  hasValue, scoreTripletsByItem, resolveNumerator, resolvePercentage
} from './scoring-triplet';
// Paging and selection for the boot-time conflict sweep, kept out of the I/O so it can be tested.
import { v4 as UUID } from 'uuid';
import { planConflictPage } from '../../../../../shared/roster/conflict-sweep';
import { RepeatSettings, repeatSettings, repeatsLeft, repeatNumber, evalLogId, isRepeat } from './repeat-sittings';
import * as attendanceRulesModule from './attendance-rules';
import { pickSubject } from './pick-subject';

/**
 * TeachApiService — the ONE stable, public contract for the Teach / class module.
 *
 * Exposed to group custom-app content as `window.T.teach` (assembled in
 * app.component) AND consumed by the core class components, so both sides go
 * through the same interface and cannot drift.
 *
 * It is a thin facade over DashboardService / ClassFormService / Router /
 * VariableService — all the business logic already lives there. This layer only
 * (a) hides the internal plumbing (classIndex, pre-fetched enabledClasses
 * arrays, curriculumFormsList, the raw `class-*` VariableService keys) behind
 * high-level methods, (b) centralises the selection/context, and (c) emits a
 * framework-agnostic event surface so content JS never touches Angular
 * internals.
 *
 * Contract stability: `version` is bumped on breaking changes; custom apps
 * should feature-detect (`window.T.teach?.version`).
 */

export type TeachContext = {
  gradeId: string;
  classId: string;
  curriculumId: string;
  subtaskId: string;
  classIndex: number;
};

// VariableService keys that hold the cross-screen selection (the single source
// of truth the class module already used).
const K_CLASS_ID = 'class-currentClassId';
const K_CURRICULUM_ID = 'class-curriculumId';
const K_ITEM_ID = 'class-currentItemId';
const K_CLASS_INDEX = 'class-classIndex';

export type ReportType =
  | 'grouping'
  | 'studentProgress'
  | 'studentSubtest'
  | 'task'
  | 'attendance'
  | 'grades';

// The kind of item a report's top bar lists.
//   'subtasks' → the subtasks (curriculum sections) of a subject (Student Grouping report)
//   'students' → the registered students          (Student Subtask report)
//   'subjects' → the subjects (curricula)          (Task report)
export type ReportBarKind = 'subtasks' | 'students' | 'subjects';

// How wide to gather the bar items.
//   'current' → only the class/subject in `ctx` (the report's route params) — the default,
//               reproduces the reports' historical, current-selection-scoped behavior.
//   'all'     → across every enabled class on the device (× every subject, for subtasks);
//               grade falls out naturally as each item carries its class's grade.
export type ReportScope = 'current' | 'all';

// One entry in a report's top bar. Carries BOTH a bare `label` (the item's own title,
// for screens that show a single class/subject) AND a `contextLabel` breadcrumb that
// disambiguates duplicate names in 'all' mode (e.g. two classes both have a "Letters"
// subtask). Full grade/class/subject metadata is included so a consumer can format its
// own label or filter however it likes.
export interface ReportBarItem {
  id: string;               // selection/route id: subtask itemId | studentId | curriculumId
  label: string;            // bare title only
  contextLabel: string;     // "Grade · Class[· Subject] · <label>"
  gradeId?: string;
  gradeLabel?: string;
  classId?: string;
  classLabel?: string;
  curriculumId?: string;
  curriculumLabel?: string;
}

@Injectable()
export class TeachApiService {

  // 1.1.0 adds the usage log (logUsage / getUsageLog); logFeedbackView now writes
  // through it. Additive only — 1.0.0 content keeps working unchanged.
  // 1.2.0 adds the placement log (logPlacement / getPlacementLog / currentClassIds) and
  // folds it into listStudents. Additive: a group with no placement rows gets byte-for-byte
  // the previous answer.
  // 1.3.0 adds listStudentIds — the same folded roster without reading a document per child,
  // for count passes. Additive; listStudents is unchanged.
  // 1.4.0 adds accessIdsForClasses — the ONE rule for who may receive a document, now that
  // placement rows, eval-log rows and assessment responses all need the same delivery list.
  // Also merges conflicting response revisions subtask by subtask. Additive.
  // 1.5.0 folds exclusive sets: groups declaring the same `exclusiveSet` within a grade are
  // alternatives, so a child holds at most one and the highest declared `order` wins. Additive —
  // a list declaring no sets folds exactly as 1.4.0 did.
  // 1.6.0 adds getPlacementStatus — "no moves" and "the moves could not be read" produced the
  // same empty answer, so an unfoldable roster was shown as current. Additive; the rosters
  // themselves are unchanged.
  // 1.7.0 adds `capabilities` and `changeToken`, and merges conflicts already on disk at boot.
  // 1.8.0 makes the eval log's DESTINATION per-ladder and folded. It used to be read from the raw
  // scalar `classId` and restamped onto "the first rows of any other group", which in a per-subject
  // deployment invented moves the child never made. Additive: a deployment with one group per child
  // and no placement rows gets byte-for-byte the previous answer.
  // 1.9.0 stamps `accessUserIds` on EVERY class-scoped response, not only curriculum assessments.
  // The register writes (attendance / behavior / scores) previously carried no delivery list at all
  // and the change-feed classifier skipped them outright, so a co-teacher never received them; and
  // even an assessment relied on a login-armed, best-effort feed firing on the author's device. Now
  // registers are stamped SYNCHRONOUSLY at save, and the classifier gives any response that names a
  // class that class's delivery list. Additive: the rule is unchanged (accessIdsForClasses per CLASS),
  // only the set of documents it reaches is widened.
  // 1.10.0 exposes the eval log's own settings through getTeachConfig (`evalLog`,
  // `testingDueDays`). Content could already READ the log but had no supported way to ask
  // whether the group keeps one, so a history section had to infer "off" from an empty list —
  // indistinguishable from a group that logs and has no assessments yet — and any
  // "overdue for a test" rule had to hardcode its own interval. Additive: the two fields are
  // new, every existing field of getTeachConfig is unchanged.
  // 1.11.0 reads the attendance form: a `status` input's options are the statuses (codes 1/2/3 or
  // present/absent/left_early), inputs after it are follow-up questions, and a `missed_sessions` clause
  // asks a return reason (getReturnRun / saveReturnReason). The rule is `attendanceRules`, so a
  // custom app applies exactly what core applies. There is no Late (owner 2026-11-25/26):
  // no app-config switch, no `late` field; code 3 is Left early and does not count present.
  readonly version = '1.11.0';

  /** The attendance status rule (attendance-rules.ts), for content to use as core does. */
  readonly attendanceRules = attendanceRulesModule;

  /**
   * What this facade can DO, for content to feature-detect against.
   *
   * ⚠️ `version` IS NOT SUFFICIENT AND NEVER WAS. Content is told to check
   * `window.T.teach?.version`, but comparing it is a string comparison — `'1.10.0' < '1.5.0'` is
   * true — and worse, 1.5.0 changed what `listStudents` RETURNS (exclusive sets fold the roster)
   * without changing its shape, which no version test can express as "may I rely on this
   * behaviour". Content already does the right thing for methods
   * (`typeof api.listStudentIds === 'function'`), which is exactly what this generalises to
   * behaviour.
   *
   * A name is added when a capability arrives and is NEVER removed or reused; removing one is a
   * breaking change and gets a major version. Names describe behaviour, not methods, so a caller
   * asks `api.capabilities.includes('placement-exclusive-sets')` rather than inferring it.
   */
  readonly capabilities: string[] = [
    'usage-log',                    // logUsage / getUsageLog
    'placement-log',                // logPlacement / getPlacementLog / currentClassIds
    'placement-fold',               // listStudents / listStudentIds return the FOLDED roster
    'placement-exclusive-sets',     // a child holds at most one group of a declared set
    'placement-status',             // getPlacementStatus distinguishes "no moves" from "unreadable"
    'student-ids',                  // listStudentIds
    'access-ids',                   // accessIdsForClasses
    'response-conflict-merge',      // conflicting revisions merged subtask by subtask
    'change-token',                 // changeToken, so content need not reach for the database
    'eval-log-destination-per-set', // the log's destination is folded and scoped to one ladder
    'response-access-generic',      // accessUserIds stamped on registers + assessments alike, by class
    'eval-log-config',              // getTeachConfig reports evalLog + testingDueDays
    'attendance-status-form'        // attendanceRules + statusConfig + return reason from the attendance form
  ];

  /** Emits the current selection context whenever it changes. */
  readonly context$ = new BehaviorSubject<TeachContext>({
    gradeId: '', classId: '', curriculumId: '', subtaskId: '', classIndex: -1,
  });

  // Cache of enabled class rows ({ id, doc, ... }); used to translate a public
  // classId into the (doc, index) that the underlying service methods need.
  private enabledClassesCache: any[] | null = null;
  private enabledClassesFor = '';
  // Grade is not persisted by the legacy keys, so track it in-memory.
  private gradeId = '';
  private selectionQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private dashboard: DashboardService,
    private classForm: ClassFormService,
    private variableService: VariableService,
    private appConfigService: AppConfigService,
    private tangyFormsInfoService: TangyFormsInfoService,
    private router: Router,
    private deviceService: DeviceService,
  ) {}

  // ── internals ──────────────────────────────────────────────────────────────

  private classDesignDocReady: Promise<void> | null = null;

  /**
   * The title to draw for a curriculum, or null when this release cannot resolve it.
   *
   * `getFormInfo` returns undefined for a form id that is not in this release's forms.json --
   * the form was never released, or the device holds a class from another group. That is normal,
   * not exceptional, so every caller skips the subject rather than reading a title off undefined.
   * Reading it took a whole report (and, before the dashboard guard, a whole class) down.
   */
  private async formTitle(formId: string): Promise<string | null> {
    const formInfo = await this.tangyFormsInfoService.getFormInfo(formId);
    return formInfo && formInfo.title ? formInfo.title : null;
  }

  /**
   * Make sure `_design/tangy-class` exists before querying one of its views.
   *
   * New installs are now given it up front (ClassDocs in the root DEFAULT_USER_DOCS), but
   * an install created BEFORE that fix has no such doc and no way to acquire one: nothing
   * installs it at runtime, and the update that creates it is skipped on a fresh install
   * (which writes atUpdateIndex = updates.length - 1). Every student query then fails with
   * a 404 "missing", which reads as an empty class rather than a broken one — a silent
   * wrong answer. Healing here costs one cached `get` per session.
   */
  private async ensureClassDesignDoc(): Promise<void> {
    if (!this.classDesignDocReady) {
      this.classDesignDocReady = (async () => {
        try { await this.classForm.initialize(); } catch (e) { /* leave the query to fail loudly */ }
      })();
    }
    return this.classDesignDocReady;
  }

  private async ensureEnabledClasses(force = false): Promise<any[]> {
    // The cache belongs to the user who filled it; a different signed-in user refills it.
    const who = this.classForm && this.classForm.currentUser ? this.classForm.currentUser() : '';
    if (force || !this.enabledClassesCache || this.enabledClassesFor !== who) {
      this.enabledClassesCache = await this.dashboard.getEnabledClasses();
      this.enabledClassesFor = who;
    }
    return this.enabledClassesCache || [];
  }

  /** The user's enabled class-registration rows ({ id, doc, ... }). */
  async getEnabledClasses(force = false): Promise<any[]> {
    return this.ensureEnabledClasses(force);
  }

  /** Teach-relevant config flags (feature toggles) for custom apps. */
  async getTeachConfig(): Promise<{ useAttendanceFeature: boolean; useBehaviorFeature: boolean; useScoresFeature: boolean; editableAttendanceDate: boolean; homeUrl: string; evalLog: boolean; testingDueDays: number }> {
    const appConfig = await this.appConfigService.getAppConfig();
    const tp: any = appConfig.teachProperties || {};
    // Behavior/Scores default to the attendance flag when unset so existing
    // groups keep all three features until they opt out of one explicitly.
    const useAttendanceFeature = tp.useAttendanceFeature || false;
    return {
      useAttendanceFeature,
      useBehaviorFeature: tp.useBehaviorFeature === undefined ? useAttendanceFeature : tp.useBehaviorFeature,
      useScoresFeature: tp.useScoresFeature === undefined ? useAttendanceFeature : tp.useScoresFeature,
      editableAttendanceDate: tp.editableAttendanceDate !== false,
      homeUrl: appConfig.homeUrl,
      // Whether this group keeps an eval log at all. Content needs this to tell "no history
      // yet" apart from "this group does not log", which an empty getEvalLog() cannot.
      evalLog: !!tp.evalLog,
      // How long a child may go untested before content should say so. Configurable because
      // a fortnight is a rhythm, not a fact — a group testing weekly and one testing termly
      // both need the same rule with a different number.
      testingDueDays: Number(tp.testingDueDays) > 0 ? Number(tp.testingDueDays) : 14,
    };
  }

  /** Force a re-read of the class list on the next access. */
  refresh(): void {
    this.enabledClassesCache = null;
  }

  /** All class-registration docs incl. archived (the config/manage screen). */
  async listAllClasses(): Promise<any[]> {
    return this.dashboard.getMyClasses();
  }

  /** The raw class-form response doc by id. */
  async getClassResponse(id: string): Promise<any> {
    return this.classForm.getResponse(id);
  }

  /** Ensure the class form service is initialised (config/list screens). */
  async initForms(): Promise<void> {
    await this.classForm.initialize();
  }

  /** Archive (or re-enable) a class doc. */
  async setClassArchived(id: string, archived: boolean): Promise<any> {
    return archived ? this.dashboard.archiveDoc(id) : this.dashboard.enableDoc(id);
  }

  /** Clear the persisted class selection (all class-* keys). */
  async clearSelection(): Promise<void> {
    await this.inOrder(async () => {
      await this.variableService.set(K_CLASS_INDEX, null);
      await this.variableService.set(K_CLASS_ID, null);
      await this.variableService.set(K_CURRICULUM_ID, null);
      await this.variableService.set(K_ITEM_ID, null);
      this.gradeId = '';
      this.refresh();
    });
    await this.emitContext();
  }

  /**
   * Runs selection reads and writes one at a time, in call order.
   * @param op the read or write
   * @returns what `op` returns
   */
  private inOrder<T>(op: () => Promise<T>): Promise<T> {
    const run = this.selectionQueue.then(op, op);
    this.selectionQueue = run.catch(() => undefined);
    return run;
  }

  /** The class-registration doc for a classId (or null). */
  async getClassDoc(classId: string): Promise<any | null> {
    const found = await this.findClass(classId);
    return found ? found.row.doc : null;
  }

  /** Resolve a public classId to its enabled-class row + index. */
  private async findClass(classId: string): Promise<{ row: any; index: number } | null> {
    const classes = await this.ensureEnabledClasses();
    const index = classes.findIndex(k => k.id === classId);
    return index === -1 ? null : { row: classes[index], index };
  }

  // ── doc helpers (pure reads off registration docs) ───────────────────────────

  /** Grade grouping key for a class doc. */
  getGradeId(classDoc: any): string {
    return this.dashboard.getGradeId(classDoc);
  }

  /** Human grade label for a class doc. */
  getGradeLabel(classDoc: any): string {
    return this.dashboard.getClassTitle(classDoc);
  }

  /** Class name (class_name with school fallbacks). */
  getClassLabel(classDoc: any): string {
    return this.dashboard.getClassName(classDoc);
  }

  /** Read an input's option list (e.g. 'period') off a class doc. */
  getOptions(name: string, classDoc: any): any[] {
    return this.dashboard.getOptions(name, classDoc) || [];
  }

  /** Subtasks (curriculum sections) for a class + subject. */
  async listSubtasks(classId: string, curriculumId: string): Promise<Array<{ title: string; id: string; classId: string; curriculumId: string }>> {
    if (!curriculumId) { return []; }
    try {
      const html = await this.dashboard.getCurriculaForms(curriculumId);
      const list = await new ClassUtils().createCurriculumFormsList(html);
      return (list || []).map((form: any) => ({ title: form.title, id: form.id, classId, curriculumId }));
    } catch (e) {
      return [];
    }
  }

  /**
   * Reusable builder for a report's top-bar item list. All three Teach reports
   * (Student Grouping → subtasks, Student Subtask → students, Task → subjects)
   * source their bar from this one method so their behavior can't drift, and a
   * custom app gets the identical list via `window.T.teach`.
   *
   * @param kind   which items to list (subtasks | students | subjects)
   * @param scope  'current' (default) = only the ctx class/subject; 'all' = every
   *               enabled class on the device (× every subject, for subtasks)
   * @param ctx    the current selection, normally the report's route params
   */
  async getReportBarItems(
    kind: ReportBarKind,
    scope: ReportScope = 'current',
    ctx: { classId?: string; curriculumId?: string; gradeId?: string } = {}
  ): Promise<ReportBarItem[]> {
    const tuples = await this.resolveBarScopes(kind, scope, ctx);
    const items: ReportBarItem[] = [];
    for (const t of tuples) {
      if (kind === 'subjects') {
        // The scope tuple already IS a class → one item per subject in it.
        const subjects = await this.listSubjects(t.classId);
        for (const s of subjects) {
          items.push(this.makeBarItem(kind, { ...t, curriculumId: s.id, curriculumLabel: s.label }, s.id, s.label));
        }
      } else if (kind === 'students') {
        const students = await this.listStudents(t.classId);
        for (const st of students) {
          const name = this.getField(st.doc, 'student_name') || this.getField(st.doc, 'name') || '';
          items.push(this.makeBarItem(kind, t, st.doc._id, name));
        }
      } else { // 'subtasks'
        const subtasks = await this.listSubtasks(t.classId, t.curriculumId);
        for (const sub of subtasks) {
          items.push(this.makeBarItem(kind, t, sub.id, sub.title));
        }
      }
    }
    return items;
  }

  /** Expand a scope into the concrete (grade,class,subject) tuples to iterate. */
  private async resolveBarScopes(
    kind: ReportBarKind,
    scope: ReportScope,
    ctx: { classId?: string; curriculumId?: string; gradeId?: string }
  ): Promise<Array<{ gradeId: string; gradeLabel: string; classId: string; classLabel: string; curriculumId?: string; curriculumLabel?: string }>> {
    const tupleForClass = async (classId: string, curriculumId?: string) => {
      const classDoc = await this.getClassDoc(classId);
      const base = {
        gradeId: (classDoc ? this.getGradeId(classDoc) : '') || ctx.gradeId || '',
        gradeLabel: classDoc ? this.getGradeLabel(classDoc) : '',
        classId,
        classLabel: classDoc ? this.getClassLabel(classDoc) : classId,
      };
      // Subtasks need a subject; resolve its label so the breadcrumb reads nicely.
      if (kind === 'subtasks' && curriculumId) {
        const subjects = await this.listSubjects(classId);
        const subj = subjects.find(s => s.id === curriculumId);
        return { ...base, curriculumId, curriculumLabel: subj ? subj.label : curriculumId };
      }
      return base;
    };

    if (scope === 'current') {
      if (!ctx.classId) { return []; }
      return [await tupleForClass(ctx.classId, ctx.curriculumId)];
    }

    // 'all' → every enabled class; for subtasks, fan out over each class's subjects.
    const classes = await this.listClasses();
    const out: Array<any> = [];
    for (const c of classes) {
      if (kind === 'subtasks') {
        const subjects = await this.listSubjects(c.id);
        for (const s of subjects) {
          out.push(await tupleForClass(c.id, s.id));
        }
      } else {
        out.push(await tupleForClass(c.id));
      }
    }
    return out;
  }

  /** Assemble a bar item: bare `label` + disambiguating `contextLabel` breadcrumb. */
  private makeBarItem(
    kind: ReportBarKind,
    t: { gradeId: string; gradeLabel: string; classId: string; classLabel: string; curriculumId?: string; curriculumLabel?: string },
    id: string,
    label: string
  ): ReportBarItem {
    const parts = [t.gradeLabel, t.classLabel];
    if (kind === 'subtasks' && t.curriculumLabel) { parts.push(t.curriculumLabel); }
    parts.push(label);
    return {
      id,
      label,
      contextLabel: parts.filter(p => p && `${p}`.trim()).join(' · '),
      gradeId: t.gradeId,
      gradeLabel: t.gradeLabel,
      classId: t.classId,
      classLabel: t.classLabel,
      curriculumId: t.curriculumId,
      curriculumLabel: t.curriculumLabel,
    };
  }

  private async emitContext(): Promise<void> {
    const ctx = await this.getContext();
    this.context$.next(ctx);
    // Framework-agnostic hook for custom-app content JS.
    try {
      document.documentElement.dispatchEvent(
        new CustomEvent('teach:context-changed', { detail: ctx })
      );
    } catch (e) { /* non-DOM env */ }
  }

  // ── context ─────────────────────────────────────────────────────────────────

  /** The current selection, read after every earlier selection call. `classIndex` is -1 for a class not enabled. */
  getContext(): Promise<TeachContext> {
    return this.inOrder(() => this.readContext());
  }

  private async readContext(): Promise<TeachContext> {
    const classes = await this.ensureEnabledClasses();
    let classId = (await this.variableService.get(K_CLASS_ID)) || '';
    if (!classId) {
      const saved = parseInt(await this.variableService.get(K_CLASS_INDEX), 10);
      classId = (classes[saved] && classes[saved].id) || '';
    }
    const classIndex = classes.findIndex(k => k.id === classId);
    const wanted = await this.variableService.get(K_CURRICULUM_ID);
    const curriculumId = classId ? pickSubject(await this.subjectIdsOf(classId), wanted) : '';
    const subtaskId = (await this.variableService.get(K_ITEM_ID)) || '';
    return { gradeId: this.gradeId, classId, curriculumId, subtaskId, classIndex };
  }

  /** Grade is a transient selection (no persisted key); kept for the wizard. */
  setCurrentGrade(gradeId: string): void {
    this.gradeId = gradeId || '';
  }

  /**
   * Selects a class. Another class drops the subject and subtask, then takes its only subject if it has one.
   * @param classId the class to select
   */
  async setCurrentClass(classId: string): Promise<void> {
    await this.inOrder(async () => {
      const previous = (await this.readContext()).classId;
      const found = await this.findClass(classId);
      await this.variableService.set(K_CLASS_ID, classId);
      await this.variableService.set(K_CLASS_INDEX, found ? found.index : null);
      if (classId !== previous) {
        await this.variableService.set(K_CURRICULUM_ID, pickSubject(await this.subjectIdsOf(classId)));
        await this.variableService.set(K_ITEM_ID, '');
      }
    });
    await this.emitContext();
  }

  /**
   * Selects a subject of the current class; a subject the class does not have clears the selection.
   * @param curriculumId the subject (curriculum form id)
   * @returns false when the subject was refused
   */
  async setCurrentSubject(curriculumId: string): Promise<boolean> {
    const accepted = await this.inOrder(async () => {
      const classId = (await this.readContext()).classId;
      const ids = classId ? await this.subjectIdsOf(classId) : [];
      const ok = !curriculumId || ids.includes(curriculumId);
      await this.variableService.set(K_CURRICULUM_ID, ok ? (curriculumId || '') : '');
      return ok;
    });
    await this.emitContext();
    return accepted;
  }

  /** The subject ids a class carries in this release, in class order; empty for an unknown class. */
  private async subjectIdsOf(classId: string): Promise<string[]> {
    const found = await this.findClass(classId);
    if (!found) { return []; }
    const curricula = (await this.dashboard.populateCurrentCurriculums(found.row.doc)) || [];
    return curricula.map((c: any) => c.name);
  }

  async setCurrentSubtask(itemId: string): Promise<void> {
    await this.inOrder(() => this.variableService.set(K_ITEM_ID, itemId || ''));
    await this.emitContext();
  }

  // ── data (read) ──────────────────────────────────────────────────────────────

  /** Distinct grades across the user's enabled classes. */
  async listGrades(): Promise<Array<{ id: string; label: string }>> {
    const classes = await this.ensureEnabledClasses();
    return this.dashboard.getGradesFromClasses(classes);
  }

  /** One choice per grade and stream across the user's enabled classes; `id` is the grade, `stream` its stream key. */
  async listGradeStreams(): Promise<Array<{ id: string; label: string; stream: string }>> {
    const classes = await this.ensureEnabledClasses();
    return this.dashboard.getGradeStreamsFromClasses(classes);
  }

  /**
   * Classes, optionally filtered to one grade, each carrying its group's declared annotations
   * (see `listSubjects`). The group comes from the class doc's `groupNodeId`; a class without one
   * comes back unannotated, which is not an error.
   * @param gradeId keeps that grade's classes
   * @param stream with a grade, keeps that stream's classes; omitted, or a one-stream grade, keeps them all
   */
  async listClasses(gradeId?: string, stream?: string): Promise<Array<{
    id: string; label: string; index: number; doc: any;
    order?: number; intake?: boolean; markerColor?: string; groupId?: string; groupLabel?: string;
  }>> {
    const classes = await this.ensureEnabledClasses();
    const base = gradeId
      ? this.dashboard.getClassesForGrade(classes, gradeId, stream)
      : classes.map((k, index) => ({
        id: k.id,
        label: this.dashboard.getClassName(k.doc) || this.dashboard.getClassTitle(k.doc) || `(${index + 1})`,
        index,
        doc: k.doc,
      }));
    const annotated = await Promise.all(base.map(async (c: any) =>
      this.dashboard.annotateWithGroup(c, c.doc && c.doc.groupNodeId)));
    return this.dashboard.sortByDeclaredOrder(annotated);
  }

  /**
   * Subjects (curricula) available for a class.
   *
   * Each carries whatever the curriculum list DECLARES about the group it belongs to --
   * `order`, `intake`, `markerColor`, `groupId`, `groupLabel` -- and nothing it does not.
   * A deployment with no `class-curriculum-list.json`, or one that never wrote the optional
   * fields, gets exactly `{id, label}` as before.
   *
   * Returned in the list's declared order. Without the list this is the order the class
   * doc's `curriculum` checkboxes happen to sit in, which is the order they were ticked --
   * arbitrary, and it is why a ladder came back shuffled on the tablet.
   *
   * ⚠️ Nothing here is INTERPRETED. `intake` is reported, not enforced: hiding groups
   * behind an intake gate is a programme decision, and an app that wants every group at
   * once is not wrong. See `annotateWithGroup` in DashboardService.
   */
  async listSubjects(classId: string): Promise<Array<{
    id: string; label: string;
    order?: number; subjectOrder?: number; intake?: boolean;
    markerColor?: string; groupId?: string; groupLabel?: string;
  }>> {
    const found = await this.findClass(classId);
    if (!found) { return []; }
    const currArray = (await this.dashboard.populateCurrentCurriculums(found.row.doc)) || [];
    const subjects = await Promise.all(currArray.map(async (c: any) =>
      this.dashboard.annotateWithGroup({ id: c.name, label: c.label }, c.name)));
    return this.dashboard.sortByDeclaredOrder(subjects);
  }

  /** Registered students for a class (raw registration rows with `.doc`). */
  async listStudents(classId: string): Promise<any[]> {
    await this.ensureClassDesignDoc();
    // getMyStudents keys the view by the classId STRING (not the class doc).
    const rows = await this.dashboard.getMyStudents(classId);
    return this.applyPlacements(classId, rows);
  }

  /**
   * Just the student ids in a class, folded — no documents read.
   *
   * `listStudents` asks the view with `include_docs`, which parses a full registration document
   * per child. A count pass wants only the ids, and SEF's does one per class variant per group:
   * fourteen classes on a boot, every document of every child parsed to produce a number. This
   * reads the index alone. Same fold, same answer.
   */
  async listStudentIds(classId: string): Promise<string[]> {
    await this.ensureClassDesignDoc();
    let ids: string[] = [];
    try {
      const db: any = await this.dashboard.getUserDB();
      const res = await db.query('tangy-class/responsesForStudentRegByClassId', {
        startkey: [classId], endkey: [classId, {}]
      });
      ids = (res.rows || []).map((r: any) => r.id);
    } catch (e) { return (await this.listStudents(classId)).map((r: any) => r.id || (r.doc && r.doc._id)); }
    const folded = await this.applyPlacements(classId, ids.map(id => ({ id })), { idsOnly: true });
    return folded.map((r: any) => r.id).filter((id: any) => id);
  }

  /**
   * The placement log, applied to a class's roster.
   *
   * The view answers from the student core's `classId`, which is the IMPORTED enrolment.
   * A child moved since then is still listed by her old class and not yet by her new one,
   * because the server projection may not have run or may not have reached this device.
   * So: drop the ones the log has moved OUT of this class's group, and add the ones it
   * has moved IN.
   *
   * With no placement rows this returns the view's own rows untouched — which is why
   * generic Teach is unaffected. A class with no `groupNodeId` (registered before the
   * roster existed) can still be vacated by `fromClassId`, but is never superseded by
   * group: a row names the group it replaces, and without one there is nothing to match.
   *
   * ⚠️ TWO RULES, NOT ONE. A row names the group it moves the child INTO, so folding on
   * that group alone can only ever ADD her — after a promotion up the ladder she read as
   * enrolled in the old group AND the new one. `fromClassId` is what vacates the origin.
   *
   * ⚠️ And the origin is matched by GROUP, not by class id. A deployment can register the
   * same class more than once (SEF does, once per school-code prefix), so the class the
   * teacher was looking at when she moved the child is often a different variant from the
   * one the child's core names. Matching ids exactly vacated nothing at all.
   */
  private async applyPlacements(classId: string, rows: any[], opts: { idsOnly?: boolean } = {}): Promise<any[]> {
    const index = await this.ensurePlacementIndex();
    if (!index.size) { return rows; }
    const groupNodeId = await this.groupNodeIdOf(classId);
    // Resolved once per index build, not once per class. A boot pass folds every class of every
    // group — fourteen of them in SEF — and each was re-deriving the identical origin map.
    const originGroups = this.placementOriginGroups || await this.originGroups(index);

    // Per student, the LATEST row that touches this class either way decides it: arriving if it
    // names this class as the destination, gone if it names it as the origin. Taking "left" and
    // "joined" as independent sets would put a child moved up the ladder and back into both
    // classes at once, because each group's winning row is still the winner for its own group.
    const latest = new Map<string, any>();
    index.forEach((row: any) => {
      const leftHere = row.fromClassId === classId
        || (!!groupNodeId && originGroups.get(row.fromClassId) === groupNodeId);
      if (!leftHere && row.toClassId !== classId) { return; }
      const held = latest.get(row.studentId);
      if (!held || (row.at || 0) > (held.at || 0)
        || ((row.at || 0) === (held.at || 0) && String(row._id) > String(held._id))) {
        latest.set(row.studentId, row);
      }
    });
    const left = new Set<string>();
    const joined = new Set<string>();
    latest.forEach((row: any, studentId: string) => {
      if (row.toClassId === classId) { joined.add(studentId); } else { left.add(studentId); }
    });

    // ⚠️ THE SET DECIDES, NOT THIS CLASS'S OWN ROWS. Everything above only ever considers rows that
    // name THIS class as a destination or origin, which is blind by construction: a child moved into
    // 2 Herufi by a second teacher has a row that never mentions 1 Herufi, so 1 Herufi went on
    // counting her. `currentClassIds` folds a child's whole history at once and was therefore already
    // right; this method answers one class at a time and needs the set restated for it. That gap is
    // why the fix looked correct per child and wrong on the tab bar.
    const declaredHere = groupNodeId ? await this.dashboard.exclusiveSetOf(groupNodeId) : null;
    if (declaredHere) {
      const rows = Array.from(index.values()) as any[];
      const sets = await this.setLookup(rows.map(r => r.groupNodeId));
      const winners = winnersInSetByStudent(
        rows, (id: string) => sets.get(id) || null, declaredHere.setKey);
      winners.forEach((row: any, studentId: string) => {
        if (row.toClassId === classId) { joined.add(studentId); left.delete(studentId); }
        else { left.add(studentId); joined.delete(studentId); }
      });
    }

    const out = (rows || []).filter((r: any) => {
      const id = r && (r.id || (r.doc && r.doc._id));
      if (joined.has(id)) { return true; }
      if (left.has(id)) { return false; }
      if (!groupNodeId) { return true; }
      const row = index.get(`${id}::${groupNodeId}`);
      return !row || row.toClassId === classId;
    });
    const present = new Set(out.map((r: any) => r && (r.id || (r.doc && r.doc._id))));

    const arriving: string[] = [];
    joined.forEach((studentId: string) => {
      if (!present.has(studentId)) { arriving.push(studentId); }
    });
    // ⚠️ AN ARCHIVED CHILD DOES NOT ARRIVE. The class view already drops archived registrations,
    // which is exactly why she is missing from `present` -- and the placement log still names her
    // class, so without this test she came straight back on every roster, list and report.
    // A count pass reads no documents for the view rows, but it must read the arrivals' to see
    // the flag; there are only ever a handful.
    if (opts.idsOnly) {
      if (!arriving.length) { return out; }
      let rows: any[] = [];
      try {
        const db: any = await this.dashboard.getUserDB();
        rows = (await db.allDocs({ keys: arriving, include_docs: true })).rows || [];
      } catch (e) { rows = arriving.map(id => ({ key: id })); }
      // A row with no doc (not delivered yet) is still counted, as before; only the archived drop.
      rows.forEach((r: any) => { if (!(r && r.doc && isArchived(r.doc))) { out.push({ id: r.key || r.id }); } });
      return out;
    }
    for (const studentId of arriving) {
      // A child moved in from another class: her core is on this device already (the
      // access axis delivered it), it just still names the old class.
      let doc: any = null;
      try { doc = await this.classForm.getResponse(studentId); } catch (e) { doc = null; }
      if (doc && isArchived(doc)) { continue; }
      if (doc) { out.push({ id: studentId, key: [classId, studentId], doc }); continue; }
      // ⚠️ SAY SO. The placement log states this child is in this class, and her registration
      // cannot be read — either it has not been delivered to this device yet or it is corrupt.
      // Dropping her silently makes the roster short by one with nothing anywhere to explain it,
      // and a teacher cannot tell that from a child who was never enrolled.
      console.warn('Teach roster: student ' + studentId + ' is placed in class ' + classId +
        ' but her registration document could not be read; she is missing from this roster.');
    }
    return out;
  }

  /** Read a field off a student (or class) registration doc. */
  getField(doc: any, field: string): any {
    return this.dashboard.getValue(field, doc);
  }

  /**
   * Full roster for a class + subject — the same data the core dashboard renders:
   * the subtask list, and each student with their per-subtask responses (which
   * carry scorePercentageCorrect), plus the scoring thresholds. Lets a custom app
   * reproduce the dashboard's progress bar / subtask dots / status exactly.
   */
  async getRoster(classId: string, curriculumId: string): Promise<{
    formList: Array<{ title: string; id: string; classId: string; curriculumId: string }>;
    students: any[];
    scoringPrimaryThreshold: number;
    scoringSecondaryThreshold: number;
  }> {
    await this.ensureClassDesignDoc();
    const html = await this.dashboard.getCurriculaForms(curriculumId);
    const curriculumFormsList = (await new ClassUtils().createCurriculumFormsList(html)) || [];
    const formList = curriculumFormsList.map((f: any) => ({ title: f.title, id: f.id, classId, curriculumId }));

    // ⚠️ The SAME fold as listStudents, and it has to be here too: this is the screen that
    // renders the children, while the counts elsewhere come from listStudents. Folding one and
    // not the other is a group whose tab says one child and whose roster is empty.
    const students = await this.applyPlacements(classId, await this.dashboard.getMyStudents(classId));
    const results = (await this.dashboard.getResultsByClass(classId, curriculumId, curriculumFormsList, null)) as any[];

    const studentsResponses: any = [];
    for (const response of results || []) {
      if (response && response.formId) {
        const sid = response.studentId;
        const map = studentsResponses[sid] || {};
        map[response.formId] = response;
        studentsResponses[sid] = map;
      }
    }

    const curriculum = { name: curriculumId };
    const studentResults = await this.dashboard.getAllStudentResults(students, studentsResponses, curriculumFormsList, curriculum);

    const appConfig = await this.appConfigService.getAppConfig();
    return {
      formList,
      students: studentResults,
      scoringPrimaryThreshold: appConfig.teachProperties?.scoringPrimaryThreshold ?? 70,
      scoringSecondaryThreshold: appConfig.teachProperties?.scoringSecondaryThreshold ?? 60,
    };
  }

  /** Per-student report cards for a class + subject (curriculum). */
  async getStudentReportCards(classId: string, curriculumId: string): Promise<any> {
    const subjects = await this.listSubjects(classId);
    const curriculum = subjects.find(s => s.id === curriculumId);
    // generateStudentReportsCards expects a curriculum object carrying `name`.
    return this.dashboard.generateStudentReportsCards(
      curriculum ? { name: curriculum.id, label: curriculum.label } : { name: curriculumId },
      classId
    );
  }

  // ── report view-models ───────────────────────────────────────────────────────
  // High-level, presentation-ready models for the three Teach reports. All the
  // per-report data assembly (averages, groupings, categorised subtest results)
  // lives HERE, not in the report components, so a screen only fetches a model
  // and renders it. A visually-different report — core or custom (window.T.teach)
  // — reuses the same model and lays it out however it likes. The models are
  // plain objects (no Angular/Material types) to stay framework-agnostic.

  /**
   * Task report for a class + subject: per-subtask averages (`totals`), the
   * ranked per-student `groupings` (name/result/percentile/status/colorClass),
   * the `studentReportsCards` map, and the subject `curriculumName`.
   */
  async getTaskReport(classId: string, curriculumId: string): Promise<{
    curriculumName: string;
    totals: any[];
    groupings: any[];
    studentReportsCards: any;
  }> {
    const classUtils = new ClassUtils();
    const subjects = await this.listSubjects(classId);
    const subj = subjects.find(s => s.id === curriculumId);
    const curriculumName = subj ? subj.label : curriculumId;

    const totals: any[] = [];
    const studentReportsCards: any = {};

    const curriculumFormHtml = await this.getCurriculaForms(curriculumId);
    const curriculumFormsList = await classUtils.createCurriculumFormsList(curriculumFormHtml);
    const itemReport = await Promise.all(curriculumFormsList.map(async (item: any) => {
      const results = await this.getResultsByClass(classId, curriculumId, curriculumFormsList, item);
      if (results.length > 0) {
        return await this.getClassGroupReport(item, classId, curriculumId, results);
      }
    }));

    const reduceClassAverage = (p: number, studentResult: any) =>
      (typeof studentResult.scorePercentageCorrect !== 'undefined' ? p + studentResult.scorePercentageCorrect : p);
    const calcAverage = (array: any[]) => array.reduce(reduceClassAverage, 0) / array.length;

    Object.keys(itemReport).forEach((key) => {
      if (typeof itemReport[key] !== 'undefined') {
        const report = itemReport[key];
        const allStudentResults = report.allStudentResults;
        const average = Math.round(calcAverage(allStudentResults));

        allStudentResults.forEach((studentResult: any) => {
          let reportCard = studentReportsCards[studentResult.id];
          if (typeof reportCard === 'undefined') {
            reportCard = { results: [], name: studentResult.name, id: studentResult.id };
          }
          reportCard.results.push(studentResult);
          studentReportsCards[studentResult.id] = reportCard;
        });

        totals.push({
          itemId: report.itemId, itemName: report.subtestName, average,
          classSize: report.classSize, studentsAssessed: report.studentsAssessed,
        });
      }
    });

    const groupings: any[] = [];
    const colorClass = ['concerning', 'poor', 'mediocre', 'good', 'great'];
    const status = ['Concerning', 'Poor', 'Mediocre', 'Good', 'Great'];
    Object.values(studentReportsCards).forEach((reportCard: any) => {
      const average = Math.round(calcAverage(reportCard.results));
      reportCard.scorePercentageCorrect = average;
      const percentile = this.calculatePercentile(average);
      groupings.push({
        name: reportCard.name, result: reportCard, percentile,
        status: status[percentile], colorClass: colorClass[percentile],
      });
    });

    groupings.sort((a, b) => {
      if (typeof a.result.scorePercentageCorrect === 'undefined' && b.result.scorePercentageCorrect) { return 1; }
      if (a.result.scorePercentageCorrect && typeof b.result.scorePercentageCorrect === 'undefined') { return -1; }
      if (a.result.scorePercentageCorrect < b.result.scorePercentageCorrect) { return 1; }
      if (a.result.scorePercentageCorrect > b.result.scorePercentageCorrect) { return -1; }
      return 0;
    });

    return { curriculumName, totals, groupings, studentReportsCards };
  }

  /**
   * Task report for ALL enabled subjects of a class at once (no subject selector).
   * One section per subject, each with an overview (students assessed + class
   * average), the per-subtask averages, and the students grouped by percentile on
   * their overall average across the subject's subtasks. Plain objects so core and
   * the custom window.T.teach app render the identical model.
   */
  async getTaskReportAll(classId: string): Promise<any> {
    const classUtils = new ClassUtils();

    // All enabled subjects of the class (same gather as the other "…All" reports).
    const classDoc = await this.getClassResponse(classId);
    const classRegistration = classUtils.getInputValues(classDoc);
    const subjectList: any[] = [];
    for (const curriculum of (classRegistration.curriculum || []) as any[]) {
      if (curriculum['value'] === 'on') {
        const label = await this.formTitle(curriculum.name);
        if (label === null) { continue; }
        subjectList.push({ id: curriculum.name, label });
      }
    }

    const colorClass = ['concerning', 'poor', 'mediocre', 'good', 'great'];
    const statusLabels = [
      _TRANSLATE('Concerning'), _TRANSLATE('Poor'), _TRANSLATE('Mediocre'), _TRANSLATE('Good'), _TRANSLATE('Great'),
    ];
    const bandLegend = [4, 3, 2, 1, 0].map(p => ({ percentile: p, status: statusLabels[p], colorClass: colorClass[p] }));

    const reduceClassAverage = (p: number, studentResult: any) =>
      (typeof studentResult.scorePercentageCorrect !== 'undefined' ? p + studentResult.scorePercentageCorrect : p);
    const calcAverage = (array: any[]) => array.reduce(reduceClassAverage, 0) / array.length;

    const subjects: any[] = [];
    for (const subjectMeta of subjectList) {
      const curriculumId = subjectMeta.id;
      const curriculumFormHtml = await this.getCurriculaForms(curriculumId);
      const curriculumFormsList = await classUtils.createCurriculumFormsList(curriculumFormHtml);

      const itemReport = await Promise.all(curriculumFormsList.map(async (item: any) => {
        const results = await this.getResultsByClass(classId, curriculumId, curriculumFormsList, item);
        if (results.length > 0) {
          return await this.getClassGroupReport(item, classId, curriculumId, results);
        }
      }));

      const subtaskAverages: any[] = [];
      const studentReportsCards: any = {};
      let classSize = 0;
      const subtaskAvgNums: number[] = [];

      Object.keys(itemReport).forEach((key) => {
        if (typeof itemReport[key] !== 'undefined') {
          const report = itemReport[key];
          classSize = report.classSize;
          const average = Math.round(calcAverage(report.allStudentResults));
          const avgPercentile = isNaN(average) ? null : this.calculatePercentile(average);

          report.allStudentResults.forEach((studentResult: any) => {
            let reportCard = studentReportsCards[studentResult.id];
            if (typeof reportCard === 'undefined') {
              reportCard = { results: [], name: studentResult.name, id: studentResult.id };
            }
            reportCard.results.push(studentResult);
            studentReportsCards[studentResult.id] = reportCard;
          });

          subtaskAverages.push({
            itemId: report.itemId,
            itemName: report.subtestName,
            average: isNaN(average) ? null : average,
            averageColorClass: avgPercentile !== null ? colorClass[avgPercentile] : 'none',
            classSize: report.classSize,
            studentsAssessed: report.studentsAssessed,
          });
          if (!isNaN(average)) { subtaskAvgNums.push(average); }
        }
      });

      // Group students by percentile on their OVERALL average across this subject.
      const bandsMap = [4, 3, 2, 1, 0].map(p => ({
        percentile: p, status: statusLabels[p], colorClass: colorClass[p], students: [] as any[],
      }));
      Object.values(studentReportsCards).forEach((reportCard: any) => {
        const average = Math.round(calcAverage(reportCard.results));
        const percentile = this.calculatePercentile(average);
        const band = bandsMap.find(b => b.percentile === percentile);
        if (band) {
          band.students.push({
            id: reportCard.id,
            name: reportCard.name,
            percentile,
            status: statusLabels[percentile],
            colorClass: colorClass[percentile],
            score: average,
            display: isNaN(average) ? '' : Math.round(average) + '%',
          });
        }
      });
      bandsMap.forEach(b => b.students.sort((a, c) => (c.score || 0) - (a.score || 0)));

      const subjAvg = subtaskAvgNums.length
        ? Math.round(subtaskAvgNums.reduce((a, b) => a + b, 0) / subtaskAvgNums.length) : null;
      const subjAvgPercentile = subjAvg !== null ? this.calculatePercentile(subjAvg) : null;

      subjects.push({
        curriculumId,
        label: subjectMeta.label,
        overview: {
          studentsAssessed: Object.keys(studentReportsCards).length,
          classSize,
          average: subjAvg,
          averageColorClass: subjAvgPercentile !== null ? colorClass[subjAvgPercentile] : 'none',
        },
        subtaskAverages,
        bands: bandsMap,
      });
    }

    return { bandLegend, subjects };
  }

  /**
   * Student Grouping report for one subtask: the `classGroupReport`
   * (allStudentResults + aggregates + feedback), the resolved `item`, and the
   * `curriculumFormsList` the caller may reuse.
   */
  async getGroupingReport(classId: string, curriculumId: string, itemId: string): Promise<{
    curriculumFormsList: any[]; item: any; classGroupReport: any;
  }> {
    const classUtils = new ClassUtils();
    const curriculumFormHtml = await this.getCurriculaForms(curriculumId);
    const curriculumFormsList = await classUtils.createCurriculumFormsList(curriculumFormHtml);
    const item = (curriculumFormsList || []).find((obj: any) => obj.id === itemId);
    const results = await this.getResultsByClass(classId, curriculumId, curriculumFormsList, item);
    const classGroupReport = await this.getClassGroupReport(item, classId, curriculumId, results);
    return { curriculumFormsList, item, classGroupReport };
  }

  /**
   * Student Grouping for ALL subtasks of a subject at once (no subtask selector).
   * Returns a subject `overview` (students assessed, average, students-to-watch,
   * the 3 hardest subtasks) and, per subtask, the students banded by percentile.
   * All five bands are always present — even empty — so the UI can render an empty
   * placeholder card that still opens that band's feedback. Plain objects so core
   * and the custom window.T.teach app render the identical model.
   */
  async getGroupingReportAll(classId: string): Promise<any> {
    const classUtils = new ClassUtils();

    // All enabled subjects of the class (like the Subtest report), so the report
    // shows a section per subject rather than a single route-scoped one.
    const classDoc = await this.getClassResponse(classId);
    const classRegistration = classUtils.getInputValues(classDoc);
    const subjectList: any[] = [];
    for (const curriculum of (classRegistration.curriculum || []) as any[]) {
      if (curriculum['value'] === 'on') {
        const label = await this.formTitle(curriculum.name);
        if (label === null) { continue; }
        subjectList.push({ id: curriculum.name, label });
      }
    }

    const colorClass = ['concerning', 'poor', 'mediocre', 'good', 'great'];
    const statusLabels = [
      _TRANSLATE('Concerning'), _TRANSLATE('Poor'), _TRANSLATE('Mediocre'), _TRANSLATE('Good'), _TRANSLATE('Great'),
    ];
    // Band legend (high→low) for the colour filter at the top of the report.
    const bandLegend = [4, 3, 2, 1, 0].map(p => ({ percentile: p, status: statusLabels[p], colorClass: colorClass[p] }));

    const subjects: any[] = [];
    for (const subjectMeta of subjectList) {
      const curriculumId = subjectMeta.id;
      const curriculumFormHtml = await this.getCurriculaForms(curriculumId);
      const curriculumFormsList = await classUtils.createCurriculumFormsList(curriculumFormHtml);

      const subtasks: any[] = [];
      const subtaskAverages: any[] = [];
      const watchSet = new Set<string>();
      const assessedUnion = new Set<string>();
      let classSize = 0;

      for (const item of curriculumFormsList as any[]) {
        const results = await this.getResultsByClass(classId, curriculumId, curriculumFormsList, item);
        const rep = await this.getClassGroupReport(item, classId, curriculumId, results);
        classSize = rep.classSize;

        const assessed = (rep.allStudentResults || []).filter((s: any) => s.percentile !== undefined && s.percentile !== null);
        assessed.forEach((s: any) => assessedUnion.add(s.id));
        (rep.studentsToWatch || []).forEach((n: string) => watchSet.add(n));

        // Bands ordered high→low; always all five so empty bands still render.
        const bands = [4, 3, 2, 1, 0].map(p => ({
          percentile: p,
          status: statusLabels[p],
          colorClass: colorClass[p],
          students: assessed
            .filter((s: any) => s.percentile === p)
            .map((s: any) => ({
              id: s.id,
              name: s.name,
              percentile: p,
              status: statusLabels[p],
              colorClass: colorClass[p],
              score: s.scorePercentageCorrect,
              display: (s.scorePercentageCorrect !== undefined && s.scorePercentageCorrect !== null)
                ? Math.round(Number(s.scorePercentageCorrect)) + '%' : '',
            })),
        }));

        // Average is out of ALL students in the class (unassessed count as 0),
        // not just the evaluated ones — rep.aveCorrectPerc divides by
        // studentsAssessed, so recompute from the sum over the full roster.
        // Still show "No results yet" (null) when nobody has been assessed.
        const sumPct = (rep.allStudentResults || []).reduce(
          (a: number, s: any) => a + (typeof s.scorePercentageCorrect === 'number' ? s.scorePercentageCorrect : 0), 0);
        const avg = (rep.studentsAssessed > 0 && rep.classSize)
          ? Math.round(sumPct / rep.classSize) : null;
        const hasAvg = avg !== null;
        const avgPercentile = hasAvg ? this.calculatePercentile(avg) : null;
        const avgColor = avgPercentile !== null ? colorClass[avgPercentile] : 'none';

        subtasks.push({
          itemId: rep.itemId,
          itemName: rep.subtestName,
          studentsAssessed: rep.studentsAssessed,
          classSize: rep.classSize,
          average: hasAvg ? avg : null,
          averageColorClass: avgColor,
          bands,
        });
        if (hasAvg) {
          subtaskAverages.push({ itemId: rep.itemId, itemName: rep.subtestName, average: avg, colorClass: avgColor });
        }
      }

      const subjAvg = subtaskAverages.length
        ? Math.round(subtaskAverages.reduce((a, b) => a + Number(b.average), 0) / subtaskAverages.length) : null;
      const subjAvgPercentile = subjAvg !== null ? this.calculatePercentile(subjAvg) : null;
      // The 3 lowest-scoring subtasks (the "questions" students struggle with most),
      // by their human title.
      const hardestSubtasks = [...subtaskAverages].sort((a, b) => Number(a.average) - Number(b.average)).slice(0, 3);

      subjects.push({
        curriculumId,
        label: subjectMeta.label,
        overview: {
          studentsAssessed: assessedUnion.size,
          classSize,
          average: subjAvg,
          averageColorClass: subjAvgPercentile !== null ? colorClass[subjAvgPercentile] : 'none',
          studentsToWatch: Array.from(watchSet),
          hardestSubtasks,
        },
        subtasks,
      });
    }

    return { bandLegend, subjects };
  }

  /**
   * Grade-wide Student Grouping report: the getGroupingReportAll model, pooled across the
   * grade's enabled classes. Each subject section takes the students of every class that
   * enables it. Same shape as getGroupingReportAll.
   * @param gradeId the grade
   * @param stream pools that stream's classes only; omitted, or a one-stream grade, pools them all
   */
  async getGroupingReportForGrade(gradeId: string, stream?: string): Promise<any> {
    const classUtils = new ClassUtils();
    const classes = await this.listClasses(gradeId, stream);

    const colorClass = ['concerning', 'poor', 'mediocre', 'good', 'great'];
    const statusLabels = [
      _TRANSLATE('Concerning'), _TRANSLATE('Poor'), _TRANSLATE('Mediocre'), _TRANSLATE('Good'), _TRANSLATE('Great'),
    ];
    const bandLegend = [4, 3, 2, 1, 0].map(p => ({ percentile: p, status: statusLabels[p], colorClass: colorClass[p] }));

    // subject curriculumId -> { label, classIds:[...] } (union across the grade).
    const subjectMap = new Map<string, { label: string; classIds: string[] }>();
    for (const c of classes) {
      const classDoc = await this.getClassResponse(c.id);
      const classRegistration = classUtils.getInputValues(classDoc);
      for (const curriculum of (classRegistration.curriculum || []) as any[]) {
        if (curriculum['value'] === 'on') {
          let entry = subjectMap.get(curriculum.name);
          if (!entry) {
            const label = await this.formTitle(curriculum.name);
            if (label === null) { continue; }
            entry = { label, classIds: [] };
            subjectMap.set(curriculum.name, entry);
          }
          entry.classIds.push(c.id);
        }
      }
    }

    const subjects: any[] = [];
    for (const [curriculumId, meta] of Array.from(subjectMap.entries())) {
      const curriculumFormHtml = await this.getCurriculaForms(curriculumId);
      const curriculumFormsList = await classUtils.createCurriculumFormsList(curriculumFormHtml);

      const subtasks: any[] = [];
      const subtaskAverages: any[] = [];
      const watchSet = new Set<string>();
      const assessedUnion = new Set<string>();
      let classSize = 0;

      for (const item of curriculumFormsList as any[]) {
        // Pool this subtask's student results across every class in the grade.
        const pooled: any[] = [];
        let itemClassSize = 0;
        let subtestName = item.title;
        let itemId = item.id;
        for (const classId of meta.classIds) {
          const results = await this.getResultsByClass(classId, curriculumId, curriculumFormsList, item);
          const rep = await this.getClassGroupReport(item, classId, curriculumId, results);
          itemClassSize += rep.classSize;
          subtestName = rep.subtestName;
          itemId = rep.itemId;
          (rep.allStudentResults || []).forEach((s: any) => pooled.push(s));
          (rep.studentsToWatch || []).forEach((n: string) => watchSet.add(n));
        }
        classSize = itemClassSize;

        const assessed = pooled.filter((s: any) => s.percentile !== undefined && s.percentile !== null);
        assessed.forEach((s: any) => assessedUnion.add(s.id));

        const bands = [4, 3, 2, 1, 0].map(p => ({
          percentile: p,
          status: statusLabels[p],
          colorClass: colorClass[p],
          students: assessed
            .filter((s: any) => s.percentile === p)
            .map((s: any) => ({
              id: s.id,
              name: s.name,
              percentile: p,
              status: statusLabels[p],
              colorClass: colorClass[p],
              score: s.scorePercentageCorrect,
              display: (s.scorePercentageCorrect !== undefined && s.scorePercentageCorrect !== null)
                ? Math.round(Number(s.scorePercentageCorrect)) + '%' : '',
            })),
        }));

        const sumPct = pooled.reduce(
          (a: number, s: any) => a + (typeof s.scorePercentageCorrect === 'number' ? s.scorePercentageCorrect : 0), 0);
        const avg = (assessed.length > 0 && classSize) ? Math.round(sumPct / classSize) : null;
        const hasAvg = avg !== null;
        const avgPercentile = hasAvg ? this.calculatePercentile(avg) : null;
        const avgColor = avgPercentile !== null ? colorClass[avgPercentile] : 'none';

        subtasks.push({
          itemId, itemName: subtestName,
          studentsAssessed: assessed.length,
          classSize,
          average: hasAvg ? avg : null,
          averageColorClass: avgColor,
          bands,
        });
        if (hasAvg) {
          subtaskAverages.push({ itemId, itemName: subtestName, average: avg, colorClass: avgColor });
        }
      }

      const subjAvg = subtaskAverages.length
        ? Math.round(subtaskAverages.reduce((a, b) => a + Number(b.average), 0) / subtaskAverages.length) : null;
      const subjAvgPercentile = subjAvg !== null ? this.calculatePercentile(subjAvg) : null;
      const hardestSubtasks = [...subtaskAverages].sort((a, b) => Number(a.average) - Number(b.average)).slice(0, 3);

      subjects.push({
        curriculumId,
        label: meta.label,
        overview: {
          studentsAssessed: assessedUnion.size,
          classSize,
          average: subjAvg,
          averageColorClass: subjAvgPercentile !== null ? colorClass[subjAvgPercentile] : 'none',
          studentsToWatch: Array.from(watchSet),
          hardestSubtasks,
        },
        subtasks,
      });
    }

    return { bandLegend, subjects };
  }

  /**
   * Student Subtest report for one student: one section per enabled subject,
   * each carrying its `categories`, per-category `totals`, and the student's
   * `studentCategorizedResults`. Ready to render as a table (or any other view).
   */
  async getSubtestReport(classId: string, studentId: string): Promise<any[]> {
    const classUtils = new ClassUtils();
    const classDoc = await this.getClassResponse(classId);
    const classRegistration = classUtils.getInputValues(classDoc);

    const curriculums: any[] = [];
    const allCurriculums = classRegistration.curriculum;
    for (const curriculum of allCurriculums as any[]) {
      if (curriculum['value'] === 'on') {
        const label = await this.formTitle(curriculum.name);
        if (label === null) { continue; }
        curriculum.label = label;
        curriculums.push(curriculum);
      }
    }

    // The bar historically supplied the student's display name; resolve it here.
    const students = await this.listStudents(classId);
    const studentRow = students.find((s: any) => s.doc && s.doc._id === studentId);
    const studentName = studentRow
      ? (this.getField(studentRow.doc, 'student_name') || this.getField(studentRow.doc, 'name') || '')
      : '';

    const subtestReports: any[] = [];
    for (const curriculum of curriculums) {
      const curriculumId = curriculum.name;
      const cssName = curriculumId.replace(/\./g, '-');
      const subtestReport: any = { curriculumId, label: curriculum.label, cssName, usingPercentages: false };

      const curriculumFormHtml = await this.getCurriculaForms(curriculumId);
      const curriculumFormsList = await classUtils.createCurriculumFormsList(curriculumFormHtml);
      const appConfig = await this.appConfigService.getAppConfig();
      let categories = appConfig.categories;
      let categoryName;
      if (typeof categories === 'undefined' || categories.length === 0) {
        categories = [];
        subtestReport.noCategories = true;
        categoryName = _TRANSLATE('Results');
      } else {
        subtestReport.noCategories = false;
        categoryName = _TRANSLATE('Unassigned Category');
      }
      categories.push(categoryName);
      subtestReport.categories = categories;

      const totals: any = {};
      for (const thisCategory of categories) { totals[thisCategory] = 0; }
      subtestReport.totals = totals;

      const studentResults: any = {};
      const forms: any = {};
      for (const form of curriculumFormsList) { forms[form.title] = {}; }
      studentResults[studentId] = forms;

      const responses = (await this.getResponsesByStudentId(studentId)).reduce((acc: any, curr: any) => {
        return curr.doc.form.id === curriculumId ? acc.concat(curr) : acc;
      }, []);
      const data = await this.transformResultSet(responses, curriculumFormsList, null);
      const results: any[] = this.clean(data, undefined);

      for (const result of results) {
        const formTitle = result.formTitle;
        const rStudentId = result.studentId;
        let category = result.category;
        const isCategory = categories.find((item: any) => item === category);
        if (!isCategory && typeof category !== 'undefined' && category !== '') {
          categories.push(category);
          totals[category] = 0;
        }
        if (category === '') { category = _TRANSLATE('Unassigned Category'); }
        let percentage, totalCorrect;
        const percentCorrect = result.scorePercentageCorrect;
        if (percentCorrect) {
          percentage = percentCorrect + '%';
          subtestReport.usingPercentages = true;
        } else {
          totalCorrect = result.totalCorrect;
        }
        const resultObject: any = {};
        for (const thisCategory of categories) { resultObject[thisCategory] = null; }
        resultObject[category] = {
          rawScore: result.score,
          totalGridAnswers: result.maxValueAnswer,
          percentage,
          totalCorrect,
          customScore: result.customScore,
        };
        totals[category] = totals[category] + parseInt(result.score);
        const formsForStudent = studentResults[rStudentId];
        if (typeof formsForStudent !== 'undefined') {
          formsForStudent[formTitle] = resultObject;
        }
      }

      subtestReport.studentCategorizedResults = [{ name: studentName, results: studentResults[studentId] }];

      // Report-card model: one card per subtask (in form order) carrying a single
      // score + percentile colour, plus the subject average across all assessed
      // subtasks. Plain objects so a differently-styled report (core OR the custom
      // window.T.teach app) can render the same numbers however it likes.
      const cardColorClass = ['concerning', 'poor', 'mediocre', 'good', 'great'];

      // Explicit per-subtask numerator/denominator inputs (a form-author convention,
      // like the `_score` field): they record "items correct" and "total items"
      // directly, so we show them verbatim — deterministic and identical across
      // subjects. Matched by name ending in `_numerator` / `_denominator` (with or
      // without the subtask-id prefix). Keyed by subtask (form) id.
      const isNum = (n: any) => typeof n === 'string' && /(^|_)numerator$/i.test(n);
      const isDen = (n: any) => typeof n === 'string' && /(^|_)denominator$/i.test(n);
      const numDenByFormId: any = {};
      for (const resp of responses as any[]) {
        const respItems = (resp.doc && resp.doc.items) || [];
        for (const it of respItems) {
          const inputs = it.inputs || [];
          const numInput = inputs.find((x: any) => x && isNum(x.name));
          const denInput = inputs.find((x: any) => x && isDen(x.name));
          const numVal = numInput && numInput.value !== '' && numInput.value != null ? Number(numInput.value) : null;
          const denVal = denInput && denInput.value !== '' && denInput.value != null ? Number(denInput.value) : null;
          if (numVal !== null || denVal !== null) {
            numDenByFormId[it.id] = { numerator: numVal, denominator: denVal };
          }
        }
      }

      // Percentage fallback (from the score pipeline) for subtasks with no explicit
      // numerator/denominator. Keyed by subtask title.
      const pctByTitle: any = {};
      for (const result of results) {
        let pct: number = null;
        if (result.scorePercentageCorrect !== undefined && result.scorePercentageCorrect !== '' && result.scorePercentageCorrect !== null) {
          pct = Math.round(Number(result.scorePercentageCorrect));
        } else if (result.customScore !== undefined && result.customScore !== '' && result.customScore !== null) {
          pct = Math.round(Number(result.customScore));
        }
        pctByTitle[result.formTitle] = pct;
      }

      const cards = (curriculumFormsList as any[]).map((form: any) => {
        const nd = numDenByFormId[form.id];
        let display = '—';
        let pct: number = null;
        let assessed = false;
        if (nd && nd.numerator !== null && nd.denominator !== null && !isNaN(nd.denominator) && nd.denominator > 0) {
          // Items correct / total items, straight from the form.
          display = `${nd.numerator}/${nd.denominator}`;
          pct = Math.round((nd.numerator / nd.denominator) * 100);
          assessed = true;
        } else {
          // No numerator/denominator on this subtask → percentage as x/y (no % sign).
          const fallbackPct = pctByTitle[form.title];
          if (fallbackPct !== null && fallbackPct !== undefined) {
            pct = fallbackPct;
            display = `${pct}/100`;
            assessed = true;
          }
        }
        const percentile = pct !== null ? this.calculatePercentile(pct) : null;
        return {
          title: form.title,
          percentage: pct,
          assessed,
          display,
          percentile,
          colorClass: percentile !== null ? cardColorClass[percentile] : 'none',
        };
      });
      // Average is over ALL subtasks in the subject (missing counts as 0), so the
      // denominator is identical for every student regardless of how many they've
      // done. Shown once at least one subtask is assessed.
      const assessedPcts = cards.filter(c => c.percentage !== null && c.percentage !== undefined).map(c => c.percentage);
      const average = assessedPcts.length ? Math.round(assessedPcts.reduce((a: number, b: number) => a + b, 0) / cards.length) : null;
      const avgPercentile = average !== null ? this.calculatePercentile(average) : null;
      subtestReport.cards = cards;
      subtestReport.average = average;
      subtestReport.averagePercentile = avgPercentile;
      subtestReport.averageColorClass = avgPercentile !== null ? cardColorClass[avgPercentile] : 'none';

      subtestReports.push(subtestReport);
    }
    return subtestReports;
  }

  // ── navigation (Router-based → works on PWA hash + APK path routing) ─────────

  /** Class-context query params (mirrors class-header.buildParams) so a class
   *  screen restores the right grade/class/subject/subtask on open. */
  private async classNavParams(): Promise<any> {
    const ctx = await this.getContext();
    const q: any = {};
    if (ctx.gradeId) { q.grade = ctx.gradeId; }
    if (ctx.classId) { q.classId = ctx.classId; }
    if (ctx.classIndex >= 0) { q.classIndex = ctx.classIndex; }
    if (ctx.curriculumId) { q.curriculumId = ctx.curriculumId; }
    if (ctx.subtaskId) { q.currentItemId = ctx.subtaskId; }
    return q;
  }

  openDashboard(): Promise<boolean> {
    return this.router.navigate(['dashboard']);
  }

  async openAttendanceDashboard(): Promise<boolean> {
    return this.router.navigate(['attendance-dashboard'], { queryParams: await this.classNavParams() });
  }

  async openAttendanceCheck(): Promise<boolean> {
    return this.router.navigate(['attendance-check'], { queryParams: await this.classNavParams() });
  }

  async openBehaviorCheck(): Promise<boolean> {
    return this.router.navigate(['behavior-check'], { queryParams: await this.classNavParams() });
  }

  async openScores(): Promise<boolean> {
    return this.router.navigate(['attendance-scores'], { queryParams: await this.classNavParams() });
  }

  openSettings(): Promise<boolean> {
    return this.router.navigate(['class-config']);
  }

  openClassRegistration(): Promise<boolean> {
    return this.router.navigate(['class-form'], {
      queryParams: { curriculum: 'class-registration' },
    });
  }

  openStudentRegistration(classId: string): Promise<boolean> {
    return this.router.navigate(['class-form'], {
      queryParams: { curriculum: 'student-registration', classId },
    });
  }

  /**
   * Open a student's registration record, read-only unless `open` names an action.
   * @param open 'edit' opens it ready to edit; 'transfer' opens the leave dialog
   */
  openStudentRecord(classId: string, studentId: string, open?: 'edit' | 'transfer'): Promise<boolean> {
    return this.router.navigate(['class-form'], {
      queryParams: { curriculum: 'student-registration', studentId, classId, responseId: studentId, viewRecord: true, open },
    });
  }

  /** Existing response id for a student's curriculum in a class (or null). */
  async getStudentResponseId(classId: string, curriculumId: string, studentId: string): Promise<string | null> {
    const resp = await this.dashboard.getCurriculumResponse(classId, curriculumId, studentId);
    return resp ? resp._id : null;
  }

  /** forms.json `repeatable` / `maxRepeats` for a curriculum form. Off unless the form opts in. */
  async getRepeatSettings(curriculumId: string): Promise<RepeatSettings> {
    let info: any = null;
    try { info = await this.tangyFormsInfoService.getFormInfo(curriculumId); } catch (e) { info = null; }
    return repeatSettings(info);
  }

  /**
   * Re-sits still allowed for a section, from getRepeatSettings and the section's roster row (whose
   * `sittings` list every sitting). 0 for a section not sat yet; Infinity when unlimited.
   */
  repeatsLeftFor(settings: RepeatSettings, response: any): number {
    if (!response) { return 0; }
    return repeatsLeft(settings, ((response.sittings || []) as any[]).filter((s: any) => s.repeatOf).length);
  }

  /**
   * Whether a child's section can be re-sat now. Only a section already sat in the main record is
   * re-sat; one never sat is sat normally, into the main record. `left` is Infinity when unlimited.
   */
  async getRepeatInfo(classId: string, curriculumId: string, studentId: string, subtaskId: string): Promise<{
    repeatable: boolean; maxRepeats: number | null; used: number; left: number; mainId: string | null;
  }> {
    const settings = await this.getRepeatSettings(curriculumId);
    const main = await this.dashboard.getCurriculumResponse(classId, curriculumId, studentId);
    const sat = !!(main && (main.items || []).some((i: any) => i.id === subtaskId));
    let used = 0;
    if (sat && settings.repeatable) {
      const responses: any[] = (await this.getResponsesByStudentId(studentId)) || [];
      used = responses.filter((r: any) => r.doc && r.doc.repeatOf === main._id && r.doc.repeatSection === subtaskId).length;
    }
    return Object.assign({}, settings, { used, left: sat ? repeatsLeft(settings, used) : 0, mainId: main ? main._id : null });
  }

  /**
   * Open a re-sit of one section. Nothing is saved until the teacher submits; the class form then
   * saves a new record holding only that section, pointing back at the main record.
   */
  async startRepeat(params: { classId: string; curriculumId: string; studentId: string; subtaskId: string }): Promise<boolean> {
    const info = await this.getRepeatInfo(params.classId, params.curriculumId, params.studentId, params.subtaskId);
    if (!info.left || !info.mainId) { return false; }
    return this.router.navigate(['class-form'], { queryParams: {
      formId: params.subtaskId,
      curriculum: params.curriculumId,
      studentId: params.studentId,
      classId: params.classId,
      itemId: params.subtaskId,
      repeatOf: info.mainId,
    }});
  }

  /**
   * Open the class-form player to run/continue an assessment for a student's
   * subtask. Maps to the exact query params the core dashboard uses.
   */
  openAssessment(params: {
    classId: string; curriculumId: string; studentId: string; subtaskId: string;
    responseId?: string | null; src?: string; title?: string;
  }): Promise<boolean> {
    return this.router.navigate(['class-form'], { queryParams: {
      formId: params.subtaskId,
      curriculum: params.curriculumId,
      studentId: params.studentId,
      classId: params.classId,
      itemId: params.subtaskId,
      src: params.src || null,
      title: params.title || null,
      responseId: params.responseId || null,
    }});
  }

  /** Open a report screen. `params` supplies classId/curriculumId/type as needed. */
  openReport(type: ReportType, params: { classId: string; curriculumId?: string; type?: string }): Promise<boolean> {
    const { classId, curriculumId, type: subType } = params;
    switch (type) {
      case 'grouping':
        return this.router.navigate(['reports/grouping', subType, classId, curriculumId]);
      case 'studentProgress':
        return this.router.navigate(['reports/studentProgressTable', subType, classId, curriculumId]);
      case 'studentSubtest':
        return this.router.navigate(['reports/studentSubtestReport', classId]);
      case 'task':
        return this.router.navigate(['reports/taskReport', classId]);
      case 'attendance':
        return this.router.navigate(['reports/attendance', classId]);
      case 'grades':
        return this.router.navigate(['reports/grades', classId]);
    }
  }

  // ── attendance & behavior (data + save, orchestrated like the core screens) ──

  private async curriculumObj(classId: string, curriculumId: string): Promise<{ name: string; label: string }> {
    const s = (await this.listSubjects(classId)).find(x => x.id === curriculumId);
    return s ? { name: s.id, label: s.label } : { name: curriculumId, label: curriculumId };
  }

  /** Sort key for a teach record: its attendance/behavior DATE (reportDate,
   *  ISO yyyy-MM-dd) so back-dated entries order chronologically; falls back to
   *  the ISO date derived from the entry timestamp when reportDate is missing. */
  private historyDateKey(doc: any): string {
    if (doc && doc.reportDate) { return doc.reportDate; }
    const ts = doc && doc.timestamp ? doc.timestamp : 0;
    return new Date(ts).toISOString().slice(0, 10);
  }

  /** Last-30 attendance history per student (statusList + overall %). Mirrors
   *  AttendanceCheck.loadAttendanceHistory. */
  private async attendanceHistory(cls: any, curriculumId: any, randomId: any, list: any[]): Promise<any> {
    const map: any = {};
    try {
      const rows = await this.dashboard.searchDocs('attendance', cls, null, null, curriculumId, randomId, true);
      const docs = (rows || []).map((r: any) => r.doc)
        .filter((d: any) => d && d.attendanceList)
        // Order by the attendance DATE (reportDate, ISO yyyy-MM-dd), not the
        // entry timestamp — so a back-dated record sits in its correct day slot.
        .sort((a: any, b: any) => this.historyDateKey(a) < this.historyDateKey(b) ? -1
          : this.historyDateKey(a) > this.historyDateKey(b) ? 1 : 0).slice(-30);
      list.forEach((s: any) => {
        const statusList: string[] = []; let present = 0, evaluated = 0;
        docs.forEach((doc: any) => {
          const rec = doc.attendanceList.find((x: any) => x.id === s.id);
          if (rec) {
            evaluated++;
            const role = attendanceRulesModule.roleOfRow(rec);
            // Left early is not present: its own dot, no credit.
            if (role === 'absent' || role === 'left_early') { statusList.push(role); }
            else { statusList.push('present'); present++; }
          } else { statusList.push('grey'); }
        });
        while (statusList.length < 30) { statusList.unshift('grey'); }
        map[s.id] = { statusList, overallPercentage: evaluated > 0 ? Math.round((present / evaluated) * 100) : 100 };
      });
    } catch (e) { /* no history */ }
    return map;
  }

  /** Last-30 behavior history per student. Mirrors BehaviorCheck.loadBehaviorHistory. */
  private async behaviorHistory(cls: any, curriculumId: any, randomId: any, list: any[], primary: number, secondary: number): Promise<any> {
    const map: any = {};
    try {
      const rows = await this.dashboard.searchDocs('behavior', cls, null, null, curriculumId, randomId, true);
      const docs = (rows || []).map((r: any) => r.doc)
        .filter((d: any) => d && d.studentBehaviorList)
        // Order by the record DATE (reportDate), not the entry timestamp.
        .sort((a: any, b: any) => this.historyDateKey(a) < this.historyDateKey(b) ? -1
          : this.historyDateKey(a) > this.historyDateKey(b) ? 1 : 0).slice(-30);
      list.forEach((s: any) => {
        const statusList: string[] = []; let total = 0, evaluated = 0;
        docs.forEach((doc: any) => {
          const rec = doc.studentBehaviorList.find((x: any) => x.id === s.id);
          const pct = rec && rec.behavior ? rec.behavior.internalPercentage : undefined;
          if (pct !== undefined && pct !== null) {
            evaluated++; total += pct;
            statusList.push(pct >= primary ? 'great' : pct >= secondary ? 'good' : 'mediocre');
          } else { statusList.push('grey'); }
        });
        while (statusList.length < 30) { statusList.unshift('grey'); }
        map[s.id] = { statusList, overallPercentage: evaluated > 0 ? Math.round(total / evaluated) : 100 };
      });
    } catch (e) { /* no history */ }
    return map;
  }

  /**
   * Attendance for a class/subject for today: the per-student list (present/
   * absent), the existing register doc (or null), and the `pending` fields
   * needed to build a new register. Mirrors AttendanceCheck.showAttendanceListing.
   *
   * A read: it never saves. Only saveAttendance writes.
   * - Today's register: a learner added after it was started is listed as
   *   present, and lands on the register at the next save.
   * - A past register lists only the learners stored on it, so an old register
   *   never gains a learner who enrolled later.
   */
  async getAttendance(classId: string, curriculumId: string, reportDate?: string): Promise<any> {
    const cls = await this.getClassDoc(classId);
    const curriculum = await this.curriculumObj(classId, curriculumId);
    const ignore = this.dashboard.getValue('ignoreCurriculumsForTracking', cls);
    // curId = the stable curriculum FORM id (curriculum.name), '' when the class
    // ignores curricula for tracking. Never the free-text label.
    const curId = ignore ? '' : curriculum.name;
    const randomId = cls && cls.metadata ? cls.metadata.randomId : undefined;
    // Folded, so a child the log has moved out of this group is off this register.
    const students = await this.applyPlacements(classId, await this.dashboard.getMyStudents(classId));
    const base = this.dashboard.generateSearchableId(cls, curId, 'attendance', randomId);
    // Attendance is date-scoped: default to today, but honour a chosen date. The id
    // is now an opaque GUID, so the chosen date lives on the doc.reportDate field
    // (which the view keys on) rather than being spliced into the id.
    const targetDate = reportDate || base.reportDate;
    const id = base.id;

    let register = null, savedList = null;
    try {
      const arr = await this.dashboard.searchDocs('attendance', cls, targetDate, null, curId, randomId, false);
      register = arr ? (arr[0] && arr[0].doc) : null;
      savedList = register ? register.attendanceList : null;
    } catch (e) { /* none yet */ }

    if (!register) {
      const have = new Set(students.map((s: any) => s.id));
      for (const id of await this.leftOn(classId, targetDate)) {
        if (have.has(id)) { continue; }
        const doc = await this.classForm.getResponse(id);
        if (doc && !isArchived(doc)) { students.push({ id, key: [classId, id], doc }); }
      }
    }
    let list = await this.dashboard.getAttendanceList(students, savedList, curriculum);
    if (register) {
      // Learners registered AFTER this record was started aren't in the saved list;
      // getAttendanceList appends them (absent=null). Today they are listed present
      // and reach the register at the next save. A past register keeps only who it holds.
      const savedIds = new Set((savedList || []).map((s: any) => s.id));
      if (targetDate < base.reportDate) {
        list = list.filter((s: any) => savedIds.has(s.id));
      } else {
        for (const s of list) { if (!savedIds.has(s.id)) { s.absent = false; } }
      }
      register.attendanceList = list;
    }
    const history = await this.attendanceHistory(cls, curId, randomId, list);

    const appConfig = await this.appConfigService.getAppConfig();
    const tp: any = appConfig.teachProperties || {};
    return {
      list, register, history, reportDate: targetDate,
      editableAttendanceDate: tp.editableAttendanceDate !== false,
      pending: {
        id, timestamp: Date.now(), classId, grade: base.grade,
        curriculumId: curId,
        schoolName: this.dashboard.getValue('school_name', cls),
        schoolYear: this.dashboard.getValue('school_year', cls),
        reportDate: targetDate, type: 'attendance',
      },
      statusConfig: await this.getAttendanceStatusConfig(),
      primaryThreshold: tp.attendancePrimaryThreshold ?? 80,
      secondaryThreshold: tp.attendanceSecondaryThreshold ?? 70,
    };
  }

  private statusConfigPromise: Promise<attendanceRulesModule.StatusConfig | null> = null;

  /** The status options + follow-up questions of the attendance form, or null when it has no
   *  `status` input (then a register is Present / Absent only). Read once per session. */
  getAttendanceStatusConfig(): Promise<attendanceRulesModule.StatusConfig | null> {
    if (!this.statusConfigPromise) {
      this.statusConfigPromise = fetch('./assets/attendance/form.html')
        .then(r => (r.ok ? r.text() : null))
        .then(t => (t == null ? null : attendanceRulesModule.readStatusConfig(t)))
        .catch(() => null);
    }
    return this.statusConfigPromise;
  }

  /** The absent registers just before `reportDate` for this learner (oldest first): the
   *  sessions a return reason covers. Its length is `missed_sessions`. */
  async getReturnRun(classId: string, curriculumId: string, studentId: string, reportDate: string): Promise<any[]> {
    return attendanceRulesModule.missedRun(await this.attendanceRegisters(classId, curriculumId), studentId, reportDate);
  }

  /** Every listed learner's missed run, from one read of the registers (the "Add reason" link). */
  async getReturnRuns(classId: string, curriculumId: string, studentIds: string[], reportDate: string): Promise<{ [id: string]: any[] }> {
    const docs = await this.attendanceRegisters(classId, curriculumId);
    const runs: { [id: string]: any[] } = {};
    for (const id of studentIds || []) { runs[id] = attendanceRulesModule.missedRun(docs, id, reportDate); }
    return runs;
  }

  private async attendanceRegisters(classId: string, curriculumId: string): Promise<any[]> {
    const cls = await this.getClassDoc(classId);
    const curriculum = await this.curriculumObj(classId, curriculumId);
    const curId = this.dashboard.getValue('ignoreCurriculumsForTracking', cls) ? '' : curriculum.name;
    const randomId = cls && cls.metadata ? cls.metadata.randomId : undefined;
    const rows = await this.dashboard.searchDocs('attendance', cls, null, null, curId, randomId, true);
    return (rows || []).map((r: any) => r.doc).filter((d: any) => d && d.attendanceList);
  }

  /** Put the return reason on each covered absent row (an empty reason removes it). */
  async saveReturnReason(run: any[], studentId: string, field: string, reason: any): Promise<void> {
    // `run` was read when Present was tapped; stamp the register as stored now, so a change made
    // meanwhile (co-teacher sync, another save) is kept. A register gone since is skipped.
    for (const old of run || []) {
      let fresh: any;
      try { fresh = await this.dashboard.getDoc(old._id); }
      catch (e) { if (e && e.status === 404) { continue; } throw e; }
      for (const doc of attendanceRulesModule.stampRun([fresh], studentId, field, reason)) {
        await this.saveAttendance(doc);
      }
    }
  }

  /** Build a fresh attendance register from getAttendance().pending + the list. */
  buildAttendanceRegister(pending: any, list: any[], period: string): any {
    return this.dashboard.buildAttendanceReport(
      pending.id, pending.timestamp, pending.classId, pending.grade,
      pending.schoolName, pending.schoolYear, pending.reportDate, pending.type, list, period || '', pending.curriculumId
    );
  }

  /** Copy the stored _rev onto a register before saving it. Only 404 (a new register) may be
   *  ignored: any other read failure means we cannot tell what is stored, so it must surface. */
  private async refreshRegisterRev(register: any): Promise<void> {
    try {
      const cur = await this.dashboard.getDoc(register._id);
      register._rev = cur._rev;
      // Lists are built from today's class, so a learner who has since left is missing.
      // Never drop a stored row: keep the ones the new list does not carry.
      const ids = new Set((register.attendanceList || []).map((r: any) => r.id));
      const kept = (cur.attendanceList || []).filter((r: any) => r && !ids.has(r.id));
      if (kept.length) { register.attendanceList = [...register.attendanceList, ...kept]; }
    }
    catch (e) { if (!e || e.status !== 404) { throw e; } }
  }

  /** Persist an attendance register (handles _rev like AttendanceCheck.save). Session-bound
   *  start/end timestamps are stamped centrally in DashboardService.saveDoc. */
  async saveAttendance(register: any): Promise<any> {
    register.attendanceList = register.attendanceList || [];
    await this.refreshRegisterRev(register);
    await this.stampClassAccess(register);
    await this.dashboard.saveDoc(register);
    return register;
  }

  /**
   * Behavior for a class/subject for today: the per-student list + register
   * (auto-created & saved when missing, like BehaviorCheck.showBehaviorListing).
   */
  async getBehavior(classId: string, curriculumId: string): Promise<any> {
    const cls = await this.getClassDoc(classId);
    const curriculum = await this.curriculumObj(classId, curriculumId);
    const ignore = this.dashboard.getValue('ignoreCurriculumsForTracking', cls);
    const curId = ignore ? '' : curriculum.name;
    const randomId = cls && cls.metadata ? cls.metadata.randomId : undefined;
    // Folded, so a child the log has moved out of this group is off this register.
    const students = await this.applyPlacements(classId, await this.dashboard.getMyStudents(classId));
    const base = this.dashboard.generateSearchableId(cls, curId, 'behavior', randomId);

    let register = null, savedList = null;
    try {
      const arr = await this.dashboard.searchDocs('behavior', cls, base.reportDate, null, curId, randomId, false);
      register = arr ? (arr[0] && arr[0].doc) : null;
      savedList = register ? register.studentBehaviorList : null;
    } catch (e) { /* none yet */ }

    const list = await this.dashboard.getBehaviorList(students, savedList, curriculum);
    if (!register) {
      register = {
        _id: base.id, timestamp: Date.now(), classId, curriculumId: curId, grade: base.grade,
        schoolName: this.dashboard.getValue('school_name', cls),
        schoolYear: this.dashboard.getValue('school_year', cls),
        reportDate: base.reportDate, studentBehaviorList: list,
        collection: 'TangyFormResponse', type: 'behavior', form: { id: 'behavior' },
        items: [
          { id: 'class-registration', title: 'Class Registration', inputs: [{}] },
          { id: 'item_1', title: 'Item 1', inputs: [{ name: 'timestamp', label: 'timestamp' }] },
        ],
        complete: false,
      };
    } else {
      register.studentBehaviorList = list;
    }
    if (students.length > 0) { await this.saveBehavior(register); }

    const appConfig = await this.appConfigService.getAppConfig();
    const tp: any = appConfig.teachProperties || {};
    const primaryThreshold = tp.behaviorPrimaryThreshold ?? 70;
    const secondaryThreshold = tp.behaviorSecondaryThreshold ?? 60;
    const history = await this.behaviorHistory(cls, curId, randomId, list, primaryThreshold, secondaryThreshold);
    return {
      list, register, history, reportDate: base.reportDate, curriculumLabel: curriculum.label,
      primaryThreshold, secondaryThreshold,
    };
  }

  async saveBehavior(register: any): Promise<any> {
    await this.refreshRegisterRev(register);
    await this.stampClassAccess(register);
    await this.dashboard.saveDoc(register);
    return register;
  }

  // ── scores (unit-based test scores; mirrors AttendanceScoresComponent) ────────

  /**
   * Scores for a class/subject: the per-student list (each carrying score_0,
   * score_1 … per unit), the `units` tab labels, and the register doc. Creates &
   * persists an empty register on first access, like showScoreListing().
   */
  async getScores(classId: string, curriculumId: string): Promise<{
    list: any[]; units: string[]; register: any; ignoreCurriculumsForTracking: boolean;
  }> {
    const cls = await this.getClassDoc(classId);
    const curriculum = await this.curriculumObj(classId, curriculumId);
    const ignore = this.dashboard.getValue('ignoreCurriculumsForTracking', cls);
    // Scores are always keyed by the curriculum id (curriculum.name), even when
    // the class ignores curricula for attendance/behavior tracking.
    const curId = curriculum.name;
    const randomId = cls && cls.metadata ? cls.metadata.randomId : undefined;
    // Folded, so a child the log has moved out of this group is off this register.
    const students = await this.applyPlacements(classId, await this.dashboard.getMyStudents(classId));
    const base = this.dashboard.generateSearchableId(cls, curId, 'scores', randomId);

    let doc: any = null, listFromDoc: any = null;
    try {
      const arr = await this.dashboard.searchDocs('scores', cls, null, null, curId, randomId, true);
      doc = arr ? (arr[0] && arr[0].doc) : null;
      listFromDoc = doc ? doc.scoreList : null;
    } catch (e) { /* none yet */ }

    const list = await this.dashboard.getScoreList(students, listFromDoc);
    const appConfig = await this.appConfigService.getAppConfig();
    const tp: any = appConfig.teachProperties || {};
    const units: string[] = tp.units || [];

    let register: any;
    if (!doc) {
      register = {
        _id: base.id, timestamp: Date.now(), classId, curriculumId: curId, grade: base.grade,
        schoolName: this.dashboard.getValue('school_name', cls),
        schoolYear: this.dashboard.getValue('school_year', cls),
        reportDate: base.reportDate, testName: '', scoreList: list,
        collection: 'TangyFormResponse', type: 'scores', form: { id: 'scores' },
        items: [
          { id: 'class-registration', title: 'Class Registration', inputs: [{}] },
          { id: 'item_1', title: 'Item 1', inputs: [{ name: 'timestamp', label: 'timestamp' }] },
        ],
        complete: false,
      };
      if (students.length > 0) { await this.saveScores(register); }
    } else {
      doc.scoreList = list;
      register = doc;
    }
    return { list, units, register, ignoreCurriculumsForTracking: !!ignore };
  }

  /** Persist a scores register (handles _rev like AttendanceScores.saveStudentScore). */
  async saveScores(register: any): Promise<any> {
    register.scoreList = register.scoreList || [];
    await this.refreshRegisterRev(register);
    await this.stampClassAccess(register);
    await this.dashboard.saveDoc(register);
    return register;
  }

  // ── attendance dashboard (class summary; mirrors AttendanceDashboard) ─────────

  /**
   * Class summary the attendance dashboard renders: each student with their
   * aggregated presentPercentage / behaviorPercentage / score(s), plus the
   * thresholds + subject list needed to colour the badges. Mirrors
   * AttendanceDashboardComponent.populateSummary.
   */
  async getAttendanceDashboard(classId: string, curriculumId: string): Promise<any> {
    const cls = await this.getClassDoc(classId);
    const currArray = (await this.dashboard.populateCurrentCurriculums(cls)) || [];
    const curriculum = currArray.find((x: any) => x.name === curriculumId) || currArray[0];
    const ignore = this.dashboard.getValue('ignoreCurriculumsForTracking', cls);
    const randomId = cls && cls.metadata ? cls.metadata.randomId : undefined;
    const appConfig = await this.appConfigService.getAppConfig();
    const tp: any = appConfig.teachProperties || {};
    const units: string[] = tp.units || [];

    const students = await this.applyPlacements(classId, await this.dashboard.getMyStudents(classId));
    const attendanceList = await this.dashboard.getAttendanceList(students, null, curriculum);
    const register = this.dashboard.buildAttendanceReport(null, null, classId, null, null, null, null, 'attendance', attendanceList);

    let selectedCurriculumId = curriculum ? curriculum.name : '';
    if (ignore) { selectedCurriculumId = ''; }

    // Score docs across every curriculum (each tagged with its curriculum).
    const scoreReports: any[] = [];
    for (const c of currArray) {
      const reports = await this.dashboard.searchDocs('scores', cls, '*', null, c ? c.name : '', randomId, true);
      (reports || []).forEach((r: any) => { r.doc.curriculum = c; scoreReports.push(r.doc); });
    }
    const attendanceReports = await this.dashboard.searchDocs('attendance', cls, '*', null, selectedCurriculumId, randomId, true);
    const behaviorReports = await this.dashboard.searchDocs('behavior', cls, '*', null, selectedCurriculumId, randomId, true);

    // Non-shared tracking: use the SELECTED subject's latest score doc.
    let scoreReport: any = ignore ? scoreReports : scoreReports.find((r: any) => r.curriculum && curriculum && r.curriculum.name === curriculum.name);

    for (const ar of attendanceReports || []) { await this.dashboard.processAttendanceReport(ar.doc.attendanceList, register); }
    for (const br of behaviorReports || []) { await this.dashboard.processBehaviorReport(br.doc.studentBehaviorList, register); }

    for (const student of attendanceList) {
      if (ignore) {
        for (let j = 0; j < scoreReports.length; j++) {
          const report = scoreReport[j];
          this.dashboard.processScoreReport(report, student, units, ignore, student, report.curriculum);
        }
      } else {
        this.dashboard.processScoreReport(scoreReport, student, units, ignore, student, curriculum);
      }
    }

    return {
      attendanceList: register.attendanceList,
      ignoreCurriculumsForTracking: !!ignore,
      currArray: currArray.map((c: any) => ({ name: c.name, label: c.label, labelSafe: c.labelSafe })),
      units,
      thresholds: {
        attendancePrimary: tp.attendancePrimaryThreshold ?? 80,
        attendanceSecondary: tp.attendanceSecondaryThreshold ?? 70,
        scoringPrimary: tp.scoringPrimaryThreshold ?? 70,
        scoringSecondary: tp.scoringSecondaryThreshold ?? 60,
        behaviorPrimary: tp.behaviorPrimaryThreshold ?? 70,
        behaviorSecondary: tp.behaviorSecondaryThreshold ?? 60,
        cutoffRange: tp.cutoffRange ?? 0,
      },
    };
  }

  /** Open the behavior scoring form for a student (new score or view existing). */
  openBehaviorForm(params: {
    classId: string; studentId: string; curriculumLabel: string; reportDate: string;
    responseId?: string | null;
  }): Promise<boolean> {
    const q: any = {
      curriculum: 'form-internal-behaviour',
      curriculumLabel: params.curriculumLabel,
      reportDate: params.reportDate,
      studentId: params.studentId,
      classId: params.classId,
      returnUrl: 'custom-app',
    };
    if (params.responseId) { q.responseId = params.responseId; q.formId = null; }
    else { q.newForm = true; }
    return this.router.navigate(['class-form'], { queryParams: q });
  }

  /** Resume where the user left off — defaults to the class dashboard. */
  resume(): Promise<boolean> {
    return this.openDashboard();
  }

  // ── generic class-data passthroughs (reports/* + student-details) ─────────────
  // Thin re-exports so the report/details screens consume ONLY the facade for
  // class DATA, keeping DashboardService/ClassFormService internal. (Shared infra
  // — AppConfigService/VariableService/TangyFormsInfoService/Router — stays direct.)

  /** Raw curriculum-forms HTML for a subject (feeds ClassUtils.createCurriculumFormsList). */
  getCurriculaForms(curriculumId: string): Promise<any> {
    return this.dashboard.getCurriculaForms(curriculumId);
  }

  /** All student responses for a class + subject (optionally a single item). */
  getResultsByClass(classId: any, curriculum: any, curriculumFormsList: any, item: any): Promise<any> {
    return this.dashboard.getResultsByClass(classId, curriculum, curriculumFormsList, item);
  }

  /**
   * Response-centric scored result rows for a class + curriculum: one row per
   * (student, subtask) built from the assessment RESPONSES, so a student who was
   * assessed in this class but has since MOVED to another subject is still included
   * (the response carries their id). Builds the fully-parsed curriculum forms list
   * internally so scoring resolves exactly like the core reports — unlike calling
   * getResultsByClass with a bare subtask list, whose entries lack `.children` and
   * therefore never score. NEW method (added for the SEF grade-wide reports); does
   * not alter any existing facade method.
   */
  async getCurriculumResultRows(classId: string, curriculumId: string): Promise<Array<{
    studentId: string; itemId: string; itemTitle: string;
    scorePercentageCorrect: number | null; timestamp: number;
    responseId: string; repeatOf: string | null;
  }>> {
    const html = await this.dashboard.getCurriculaForms(curriculumId);
    const curriculumFormsList = (await new ClassUtils().createCurriculumFormsList(html)) || [];
    const titleById: { [id: string]: string } = {};
    (curriculumFormsList as any[]).forEach((f: any) => { titleById[f.id] = f.title; });
    await this.ensureClassDesignDoc();
    const results = (await this.dashboard.getResultsByClass(classId, curriculumId, curriculumFormsList, null)) as any[];
    // One row per SITTING: a gate deciding "passed in any sitting" needs every one, re-sits included.
    const sittings = [].concat(...(results || []).map((r: any) => r.sittings || [r]));
    return sittings.map((r: any) => {
      const spc = r.scorePercentageCorrect;
      return {
        studentId: r.studentId,
        itemId: r.formId,
        itemTitle: titleById[r.formId] || r.formId,
        scorePercentageCorrect: (spc === undefined || spc === null || spc === '') ? null : Number(spc),
        timestamp: r.lastModified || r.startDatetime || 0,
        responseId: r._id,
        repeatOf: r.repeatOf || null,
      };
    });
  }

  /** Class grouping report for one subtask item. */
  getClassGroupReport(item: any, classId: any, curriculumId: any, results: any): Promise<any> {
    return this.dashboard.getClassGroupReport(item, classId, curriculumId, results);
  }

  /** Feedback record for a percentile within a subtask. */
  getFeedback(percentile: any, curriculumId: any, itemId: any): Promise<any> {
    return this.dashboard.getFeedback(percentile, curriculumId, itemId);
  }

  /** Every feedback item answering for a percentile within a subtask, most specific first.
   *  Several can match at once — a tagged activity for the band plus a lesson written for
   *  the whole form — so this returns the list where getFeedback returns only the best. */
  getFeedbackList(percentile: any, curriculumId: any, itemId: any): Promise<any> {
    return this.dashboard.getFeedbackList(percentile, curriculumId, itemId);
  }

  /** Every feedback item authored for one form, unfiltered. */
  getFeedbackItems(curriculumId: any): Promise<any> {
    return this.dashboard.getFeedbackItems(curriculumId);
  }

  /** Human-readable percentile range label. */
  calculatePercentileRange(percentile: any): any {
    return this.dashboard.calculatePercentileRange(percentile);
  }

  /** Percentile bucket for a score. */
  calculatePercentile(value: any): any {
    return this.dashboard.calculatePercentile(value);
  }

  /** Query stored teach docs (attendance/behavior/scores). curriculumId = the
   *  curriculum form id (curriculum.name), or '' for none. */
  searchDocs(type: any, cls: any, startDate: any, endDate: any, curriculumId: any, randomId: any, all: any): Promise<any> {
    return this.dashboard.searchDocs(type, cls, startDate, endDate, curriculumId, randomId, all);
  }

  /** Build the per-student attendance list (seeded from a saved list if any). */
  getAttendanceList(students: any, savedList: any, curriculum: any): Promise<any> {
    return this.dashboard.getAttendanceList(students, savedList, curriculum);
  }

  /** Build an attendance register doc (full DashboardService signature). */
  buildAttendanceReport(id: any, timestamp: any, classId: any, grade: any, schoolName: any,
                        schoolYear: any, reportDate: any, type: any, list: any, period?: any, curriculumId?: any): any {
    return this.dashboard.buildAttendanceReport(id, timestamp, classId, grade, schoolName, schoolYear, reportDate, type, list, period, curriculumId);
  }

  /** Fold an attendance record into a register's running totals. */
  processAttendanceReport(attendanceList: any, register: any): any {
    return this.dashboard.processAttendanceReport(attendanceList, register);
  }

  /** Fold a behavior record into a register's running totals. */
  processBehaviorReport(behaviorList: any, register: any): any {
    return this.dashboard.processBehaviorReport(behaviorList, register);
  }

  /** Fold a score record into a student's running totals. */
  processScoreReport(report: any, student: any, units: any, ignore: any, student2: any, curriculum: any): any {
    return this.dashboard.processScoreReport(report, student, units, ignore, student2, curriculum);
  }

  /** Per-student report cards for a curriculum (raw DashboardService form). */
  generateStudentReportsCards(curriculum: any, classId: any): Promise<any> {
    return this.dashboard.generateStudentReportsCards(curriculum, classId);
  }

  /** Rank a set of student report cards. */
  rankStudentScores(cards: any): any {
    return this.dashboard.rankStudentScores(cards);
  }

  /** Transform raw responses into the reporting result set. */
  transformResultSet(responses: any, curriculumFormsList: any, arg: any): any {
    return this.dashboard.transformResultSet(responses, curriculumFormsList, arg);
  }

  /** Clean a transformed result set. */
  clean(data: any, arg: any): any {
    return this.dashboard.clean(data, arg);
  }

  /** Read a named value off a registration doc (DashboardService signature: field, doc). */
  getValue = (field: any, doc: any): any => this.dashboard.getValue(field, doc);

  /** Resolve the selected class doc from the enabled-class list + index. */
  getSelectedClass(enabledClasses: any, classIndex: any): any {
    return this.dashboard.getSelectedClass(enabledClasses, classIndex);
  }

  /** The subject (curriculum) rows for a class doc, with labels. */
  populateCurrentCurriculums(classDoc: any): Promise<any> {
    return this.dashboard.populateCurrentCurriculums(classDoc);
  }

  /** Grade title off a class doc. */
  getClassTitle = (classDoc: any): any => this.dashboard.getClassTitle(classDoc);

  /** All response docs for a student id (ClassFormService). */
  getResponsesByStudentId(studentId: string): Promise<any> {
    return this.classForm.getResponsesByStudentId(studentId);
  }

  /** Persist a raw doc to the user DB. */
  saveDoc(doc: any): Promise<any> {
    return this.dashboard.saveDoc(doc);
  }

  /** Fetch a raw doc from the user DB by id. */
  getDoc(id: string): Promise<any> {
    return this.dashboard.getDoc(id);
  }

  /** Archive a doc (student or class) by id. */
  archiveDoc(id: string): Promise<any> {
    return this.dashboard.archiveDoc(id);
  }

  /** Save a class-form response doc (ClassFormService). */
  saveClassResponse(doc: any): Promise<any> {
    return this.classForm.saveResponse(doc);
  }

  /** Selects the most recently modified enabled class, as after registering a class. */
  async selectNewestClass(): Promise<void> {
    const classes = await this.ensureEnabledClasses(true);
    if (classes.length) { await this.setCurrentClass(classes[classes.length - 1].id); }
  }

  /**
   * The current selection in the shape older content reads. Writes nothing; both arguments are ignored.
   * @returns classIndex, currentItemId, currentClassId, curriculumId (null when none) and the class doc
   */
  async initExposeVariables(_classIndex?: number, _curriculumId?: string): Promise<any> {
    const ctx = await this.getContext();
    const currentClass = await this.getClassDoc(ctx.classId);
    return {
      classIndex: ctx.classIndex, currentItemId: ctx.subtaskId, currentClassId: ctx.classId,
      curriculumId: ctx.curriculumId || null, currentClass
    };
  }

  /** Merge student rows with their per-form responses into roster results. */
  getAllStudentResults(students: any, studentsResponses: any, curriculumFormsList: any, curriculum: any): Promise<any> {
    return this.dashboard.getAllStudentResults(students, studentsResponses, curriculumFormsList, curriculum);
  }

  /** The stored curriculum response doc for a student (or null). */
  getCurriculumResponse(classId: any, curriculumId: any, studentId: any): Promise<any> {
    return this.dashboard.getCurriculumResponse(classId, curriculumId, studentId);
  }

  // ── evaluation log (flat, exportable history of every assessment save) ────────
  // Opt-in per group via appConfig.teachProperties.evalLog. Every curriculum
  // assessment save is flattened into one `student-log` doc per (student, subject,
  // subtask), upserted in place and stamped with the eval timestamp + the student's
  // classId AT EVAL TIME. Because each row carries its own classId, a cohort that
  // moves class-to-class shows its movement simply as the classId changing across a
  // student's time-ordered rows — no separate "move" capture needed. The docs are
  // shaped like the attendance/behavior/scores registers (collection
  // TangyFormResponse, form.id 'student-log') so they drop into the standard group
  // CSV export as one flat dataset — no join, no date-math.

  private evalLogStarted = false;
  private evalLogClsCache = new Map<string, any[]>();   // curriculumId -> curriculumFormsList
  private evalLogFeed: any = null;                      // live changes feed, so logout can cancel it
  // Which arming attempt-chain is the current one. Bumped by every fresh `startEvalLog()` and by
  // `stopEvalLog()`, so a chain still sleeping between retries checks the token when it wakes and
  // exits if it has been superseded. Without it, retrying for as long as it takes (below) would
  // leave one chain per login running against one user database each.
  private evalLogArmToken = 0;

  /** Begin logging assessment saves to flat `student-log` docs. Gated by
   *  appConfig.teachProperties.evalLog; idempotent (safe to call repeatedly).
   *
   *  Called from announceReady() during app bootstrap, where the app config or
   *  user DB may not be ready yet. The previous version bailed permanently on any
   *  boot-time miss (config not loaded, or getUserDB() throwing before the DB was
   *  open), which left the eval log silently disabled for the whole session — no
   *  live capture, no backfill. It now retries with a short backoff until the
   *  change feed is actually attached, so a transient boot race self-recovers.
   *  `evalLogStarted` is only set true AFTER the live feed is wired, so a failure
   *  anywhere before that re-arms the retry instead of pinning it disabled.
   *
   *  Also called on login (app.component subscribes to userLoggedIn$), which is what
   *  covers a FRESH INSTALL: at bootstrap nobody is logged in yet, getUserDatabase()
   *  throws by design, and the retry budget below (10 x 3s = 30s) expires long before
   *  a user has finished registering and filling in their profile. Nothing re-armed it
   *  afterwards, so the eval log stayed dead for that entire session -- no live
   *  capture and no backfill -- and only looked fine on the NEXT launch, when the
   *  persisted session meant the user was already logged in at boot. Login is a state
   *  change, not a race, so it gets an event rather than a longer timer. */
  async startEvalLog(attempt = 0, token = ++this.evalLogArmToken): Promise<void> {
    if (this.evalLogStarted) { return; }
    // Superseded: a later login (or a logout) started its own chain, so this one stops rather than
    // racing it. Only a call that omits `token` bumps the counter, so a retry never supersedes itself.
    if (token !== this.evalLogArmToken) { return; }
    const RETRY_MS = 3000, MAX_RETRY_MS = 30000, WARN_AT = 10;
    /**
     * ⚠️ THIS NEVER GIVES UP, AND THAT IS THE FIX (finding 67).
     *
     * The budget used to be ten attempts three seconds apart and then permanent silence. Nothing
     * re-armed after that, so whatever the eval log needed at boot and did not have, it never asked
     * for again — the session ran to its end with no live capture and no backfill, and the log only
     * looked healthy on the NEXT launch, when a persisted session meant everything was ready at
     * boot. Observed on a session created by the registration wizard: a child was assessed, scored,
     * and counted in the group report, and her own report said she had never been assessed. Signing
     * out and back in fixed it — and back-filled the missing row, which is how we know the arming
     * had never completed rather than the write having failed.
     *
     * A fixed budget is a guess about how long the app takes to become ready, and it is wrong on
     * exactly the devices that matter: a fresh install, where registration, profile entry and the
     * first sync all sit between boot and a usable user database. So the retry backs off instead of
     * expiring, and says so once at the old give-up point — the silence is what kept the cause
     * unisolated, since every failure path here returns quietly by design.
     */
    const retry = (why: string) => {
      if (attempt === WARN_AT) {
        console.warn('Teach eval log: still not armed after ' + WARN_AT + ' attempts (' + why +
          '). Continuing to retry; assessments saved before it arms are recovered by the backfill.');
      }
      const delay = Math.min(RETRY_MS * (attempt + 1), MAX_RETRY_MS);
      setTimeout(() => { this.startEvalLog(attempt + 1, token).catch(() => {}); }, delay);
    };
    let appConfig: any;
    try { appConfig = await this.appConfigService.getAppConfig(); } catch (e) { return retry('app config threw'); }
    // No config at all => it could not be read yet; retry. A config WITHOUT teachProperties is
    // not "still loading" -- getAppConfig() answers the whole app-config.json or throws -- it is
    // a group that runs no Teach (a coach group), so stop for good. Retrying there left a 30 s
    // timer running for the whole session and a "still not armed" warning on every coach tablet.
    // Present but evalLog falsy => the group opted out, so stop for good too.
    if (!appConfig) { return retry('the app config answered nothing'); }
    if (!appConfig.teachProperties) { return; }
    if (!(appConfig.teachProperties as any).evalLog) { return; }
    let db: any;
    try { db = await this.dashboard.getUserDB(); } catch (e) { return retry('getUserDB threw: ' + (e && e.message)); }
    if (!db) { return retry('getUserDB answered null'); }
    // Wire the live change feed first; only mark started once it is actually
    // attached so any failure here falls through to a retry.
    try {
      // `conflicts: true` so a change carries `_conflicts`. Two teachers of one class now
      // hold the SAME response document, so a shared child assessed on both tablets is a
      // revision conflict rather than two forked documents — and CouchDB's winner is
      // arbitrary. Without this the feed never learns a conflict happened.
      this.evalLogFeed = db.changes({ since: 'now', live: true, include_docs: true, return_docs: false, conflicts: true })
        .on('change', (change: any) => { this.handleEvalLogChange(change.doc).catch(() => {}); });
    } catch (e) { return retry('db.changes threw: ' + (e && e.message)); }
    this.evalLogStarted = true;
    // One-time-per-device backfill of existing responses (runs alongside live updates).
    this.backfillEvalLog().catch(() => { /* best effort */ });
    // EVERY start, not once ever. See sweepEvalLogConflicts.
    this.sweepEvalLogConflicts().catch(() => { /* best effort */ });
  }

  /**
   * Merge conflicts that were ALREADY ON DISK when the feed was armed.
   *
   * ⚠️ THE LIVE FEED CANNOT SEE THEM. It is `since: 'now'`, so a conflict that arrived during the
   * previous session, or in the sync that ran before login finished, generates no change and is
   * never merged — the document keeps whichever revision CouchDB arbitrarily picked as the winner,
   * which for a shared child means one teacher's subtasks silently beating the other's.
   *
   * ⚠️ AND `backfillEvalLog` IS NOT THE SAFETY NET, though it looks like one. It runs ONCE EVER
   * (marker `student-log-backfill-done`) and feeds documents from `getResponsesByStudentId`, which
   * does not request `conflicts: true` — so `_conflicts` is absent and `resolveResponseConflicts`
   * returns immediately. It would report success having merged nothing.
   *
   * Running on every `startEvalLog` makes the merge a property of the data rather than of timing:
   * whenever the log is armed, what is on disk gets reconciled. Merging is idempotent (the winner is
   * newest-wins by `tangerineModifiedOn`, and a document with no `_conflicts` returns untouched), so
   * repeating it costs a read and changes nothing.
   *
   * ⚠️ BOUNDED, AND IT SAYS SO WHEN IT STOPS EARLY. `allDocs` is the only way to ask for conflicts
   * across a database — a view cannot return `_conflicts` — so this pages rather than loading a
   * tablet's whole database at once. A silent cap would read as "everything is merged" when it is
   * not, so hitting the cap is logged.
   */
  private async sweepEvalLogConflicts(): Promise<void> {
    const PAGE = 200;
    const MAX_PAGES = 50;              // 10,000 documents; a school year of one teacher's work
    const CURSOR = 'student-log-conflict-cursor';
    let db: any;
    try { db = await this.dashboard.getUserDB(); } catch (e) { return; }
    // ⚠️ THE CAP IS A PAUSE ONLY IF THE CURSOR OUTLIVES THE RUN. Every run used to restart at
    // `startkey: null`, so on a database larger than PAGE * MAX_PAGES the same first 10,000
    // documents were re-read on every `startEvalLog` and a conflict past them was never merged on
    // this tablet -- not slowly, never. Resuming makes resolution eventual, which is the property
    // the whole device-side merge depends on: the losing revision is only reachable from a device,
    // and only while that device still holds it.
    let cursorDoc: any = null;
    let startkey: any = null;
    try {
      cursorDoc = await this.dashboard.getDoc(CURSOR);
      startkey = (cursorDoc && cursorDoc.startkey !== undefined) ? cursorDoc.startkey : null;
    } catch (e) { /* first run on this tablet */ }
    let pages = 0;
    let merged = 0;
    while (pages < MAX_PAGES) {
      let res: any;
      // `limit: PAGE + 1` deliberately — the extra row is the answer to "is there more", and its key
      // is where the next page starts. See planConflictPage, which owns that contract and is tested.
      const opts: any = { include_docs: true, conflicts: true, limit: PAGE + 1 };
      if (startkey !== null) { opts.startkey = startkey; }
      try { res = await db.allDocs(opts); } catch (e) { return; }
      const plan = planConflictPage((res && res.rows) || [], PAGE);
      for (const doc of plan.merge) {
        // The same classification the live feed uses, so a conflicted document that is not a
        // curriculum assessment is skipped by exactly one rule rather than two.
        await this.handleEvalLogChange(doc).catch(() => {});
        merged++;
      }
      pages++;
      // Reached the end: clear the cursor so the next run starts over and picks up conflicts that
      // arrived near the beginning. A cursor left pinned past a tablet's own data would be a worse
      // bug than the one this fixes, and silent in the same way.
      if (plan.lastPage || plan.nextStartkey === null) {
        await this.saveSweepCursor(CURSOR, null, cursorDoc);
        return;
      }
      startkey = plan.nextStartkey;
    }
    await this.saveSweepCursor(CURSOR, startkey, cursorDoc);
    console.warn('Teach eval log: conflict sweep paused at the ' + (PAGE * MAX_PAGES) +
      '-document cap after merging ' + merged + '; the next run resumes from ' + startkey + '.');
  }

  /** Where the conflict sweep stopped, so the next one carries on rather than re-reading the same
   *  first pages. Best-effort by design: a failed write costs one repeated page, and throwing here
   *  would abort a sweep that has already done its work. */
  private async saveSweepCursor(id: string, startkey: any, cursorDoc: any): Promise<void> {
    const doc: any = { _id: id, collection: 'TangyLog', type: 'marker', startkey, timestamp: Date.now() };
    if (cursorDoc && cursorDoc._rev) { doc._rev = cursorDoc._rev; }
    try { await this.dashboard.saveDoc(doc); } catch (e) { console.warn('Teach eval log: saving the conflict-sweep cursor failed (best effort): ' + (e && e.message)); }
  }

  /** Detach the eval log, so the next login re-attaches it to ITS OWN user database.
   *
   *  The change feed is bound to one user's DB, and `evalLogStarted` used to latch true
   *  for the life of the page. On a shared tablet that meant user B's login was a no-op
   *  -- the feed was still pointed at user A's database, so B's assessments were never
   *  logged, while A's feed kept running. Cancel the feed and clear the per-user caches
   *  so login starts clean. */
  stopEvalLog(): void {
    try { if (this.evalLogFeed && this.evalLogFeed.cancel) { this.evalLogFeed.cancel(); } } catch (e) { /* already gone */ }
    this.evalLogFeed = null;
    this.evalLogStarted = false;
    // Kill any retry chain still sleeping. It would otherwise wake after the logout and arm the log
    // against whoever is logged in by then — or, on a shared tablet, against nobody.
    this.evalLogArmToken++;
    this.evalLogClsCache.clear();
  }

  /** Walk every enabled class's students once and log their existing responses so
   *  the log covers history, not just saves made after this device enabled it. */
  private async backfillEvalLog(): Promise<void> {
    // ⚠️ THE MARKER IS VERSIONED, AND THE BUMP IS THE POINT. Every device that was in the field
    // while the change feed was silently unarmed (finding 67) has this marker already set, so the
    // one healing pass it gets was spent before there was anything to heal -- fixing the writer
    // does nothing for the rows already missed. A new name buys exactly one more pass per device,
    // ever, which is why this is a rename and not an ungating: the recurring cost is unchanged.
    const marker = 'student-log-backfill-done-v2';
    try { await this.dashboard.getDoc(marker); return; } catch (e) { /* not done yet */ }
    const classes = await this.ensureEnabledClasses();
    for (const c of classes) {
      let students: any[] = [];
      try { students = await this.dashboard.getMyStudents(c.id); } catch (e) { continue; }
      for (const st of students) {
        const sid = st.doc && st.doc._id;
        if (!sid) { continue; }
        let responses: any[] = [];
        try { responses = await this.getResponsesByStudentId(sid); } catch (e) { continue; }
        for (const r of responses || []) { await this.handleEvalLogChange(r.doc); }
      }
    }
    try { await this.dashboard.saveDoc({ _id: marker, collection: 'TangyLog', type: 'marker', timestamp: Date.now() }); } catch (e) {}
  }

  /**
   * Classify a changed response and give it its delivery list; and, when it is a curriculum
   * assessment, also merge conflicts and log it.
   *
   * ⚠️ EVERY class-scoped response is stamped, not just curriculum assessments. Registers
   * (attendance / behavior / scores) used to be skipped outright here, so a co-teacher never
   * received them — the same "a delivery mechanism wired to a shape the producer never writes"
   * failure that hit eval rows and responses before. The rule is unchanged (the teachers of the
   * class the document names, `accessIdsForClasses`); only the set of documents it reaches widens.
   * The registers are ALSO stamped synchronously at save (`stampClassAccess`); this is the backstop
   * for a register that arrived by sync, or was written before this build, or before the feed armed.
   *
   * ⚠️ NOT PRIVATE: the change feed is no longer the only caller. `saveResponse` calls this on the
   * save path itself, because a feed is a piece of timing and timing is what failed (finding 67).
   * Two producers are safe here and not a duplicate: the eval-log row id is deterministic
   * (`student-log_<student>_<curriculum>_<item>`), so every producer is an upsert of one row.
   */
  async handleEvalLogChange(doc: any): Promise<void> {
    if (!doc || doc.collection !== 'TangyFormResponse' || isArchived(doc)) { return; }
    if (doc.form && doc.form.id === 'student-log') { return; }        // our own log docs
    // A student registration changing means the child may have been MOVED to another
    // class. The assessment that moved them was logged a moment earlier, when their
    // destination was not known yet, so re-stamp it rather than logging anything new.
    if (doc.form && doc.form.id === 'student-registration') {
      await this.restampDestination(doc).catch(() => {});
      return;
    }
    // class-registration is a roster document; its delivery is the reconciler's job, not ours.
    if (doc.form && doc.form.id === 'class-registration') { return; }
    const meta = (doc.metadata && doc.metadata.studentRegistrationDoc) || {};
    const isRegister = ['attendance', 'behavior', 'scores', 'form-internal-behaviour'].indexOf(doc.type) !== -1
      || (doc.form && ['attendance', 'behavior', 'scores', 'form-internal-behaviour'].indexOf(doc.form.id) !== -1);
    // Registers and any response without an assessment's student-registration metadata get only the
    // delivery stamp — there is no ladder to log. `ensureResponseAccess` reads `doc.classId`, which
    // registers and assessments both carry, and never clobbers an existing list with an empty one.
    if (isRegister || !meta.id || !meta.classId) {
      await this.ensureResponseAccess(doc, meta).catch(() => {});
      return;
    }
    const merged = await this.resolveResponseConflicts(doc).catch(() => doc);
    // ⚠️ LOG FROM WHAT WAS STORED, NOT FROM WHAT WE HELD (finding 90). `ensureResponseAccess` saves a
    // COPY, and `UserDatabase.put` re-stamps `tangerineModifiedOn` to `Date.now()` unconditionally —
    // so the object still in hand carries the time from BEFORE that write. Stamping the row from it
    // gave the row a `timestamp` no revision of the response has, which is precisely the identity
    // `eval-log-conflicts.js` arbitrates on: with no match it falls through to newest-row, and
    // newest-row is not the row belonging to the response the server serves. The report then quotes
    // one teacher while the marks underneath are another's, permanently.
    const stamped = await this.ensureResponseAccess(merged || doc, meta).catch(() => null);
    await this.logCurriculumResponse(stamped || merged || doc, meta);
  }

  /**
   * THE one rule for who may receive a document: the teachers of the classes it belongs to.
   *
   * Every writer here used to compute this for itself — the placement row from its destination
   * class, the log row from two classes, the response from its own. Three copies of one rule is
   * why the same omission had to be found three separate times, each by a teacher staring at a
   * screen that disagreed with her colleague's. There is one copy now.
   *
   * Per CLASS, never per group: a different subject's class has different teachers, so this
   * grants nothing beyond who is already registered to teach those children. Duplicates are
   * dropped and order is not meaningful — callers compare it as a set.
   *
   * ⚠️ READ THE CLASS'S `accessUserIds`, NOT ITS `teacherProfileIds` (finding 66). The two lists
   * mean different things and both belong on the class. `teacherProfileIds` is the roster's record
   * of who was ASSIGNED and rightly keeps naming a teacher after she leaves — it is history, and
   * keeping it is what makes re-activation a recompute rather than a re-import. `accessUserIds` is
   * the server's answer to who may receive the class TODAY: every reconciler computes
   * `deactivatedTeacherIds` (archived union blocked) and subtracts it, and `reconcileClassAccess`
   * writes the result back onto the class. Reading the first list meant the server removed a
   * departed teacher and the next assessment any colleague saved put her back — then the next sync
   * pushed that copy over the server's own correction. Sixteen documents on the rig, up from six,
   * after two ordinary assessments.
   *
   * ⚠️ ABSENT IS NOT EMPTY, and the fallback turns on it. A class with NO `accessUserIds` has never
   * been reconciled (the reconciler is newer than most data), so it falls back to the assigned
   * teachers — answering [] there would silently stop delivery for every co-teacher on every group
   * that has not run it. A class with an `accessUserIds` that is present and EMPTY is the
   * reconciler saying "nobody", which is what it writes for a closed or archived class; falling
   * back there would re-admit exactly the people it just cleared.
   */
  async accessIdsForClasses(classIds: any): Promise<string[]> {
    const list: string[] = (Array.isArray(classIds) ? classIds : [classIds]).filter(x => x);
    const out: string[] = [];
    for (const classId of list) {
      const described = await this.describeClass(String(classId));
      const delivery: string[] = Array.isArray(described.accessUserIds)
        ? described.accessUserIds
        : (described.teacherProfileIds || []);
      delivery.forEach((id: string) => {
        if (id && out.indexOf(id) === -1) { out.push(id); }
      });
    }
    return out;
  }

  /**
   * True when the stored eval-log row already says what this pass would say, so the write is skipped.
   *
   * ⚠️ STAMP ON CREATE ONLY. This used to require the DELIVERY LIST to match as well, on the reasoning
   * that a teacher added to the class after the row was written is not on it and would never see the
   * row. That defence is stale twice over: `accessIdsForClasses` already copies the class document's
   * list rather than computing one, so the device holds no opinion of its own, and steps 3, 4 and 6 of
   * the server's `reconcileAll` restamp assessments, registers, the class and the eval log whenever the
   * teacher set changes (findings 75 and 76). The device was duplicating server work.
   *
   * It was not free. A CouchDB conflict is a fork in the REVISION TREE, not a disagreement about
   * values: N devices holding one row each rewrite it from their own `_rev` when the delivery list
   * moves, and nothing compares the bodies, so N-1 identical branches are created every time. Measured
   * on the rig: 22 of 25 stamped rows were same-value forks, and one row accumulated a fresh branch on
   * EVERY sync while its score never changed. Worse, the rewrite is built from scratch and carries no
   * `contestedBy`, so a device that re-stamped a row the server had resolved erased the contest marker
   * the reports read (findings 81 and 83).
   *
   * Value-convergence cannot prevent a conflict; only not writing can. So the guard is now exactly
   * that comparison: same assessment, already stored, leave it alone.
   *
   * ⛔ ROW CREATION STILL STAMPS. `cur` is null for a row that does not exist yet, and this returns
   * false, so the create path below writes `accessUserIds` as it always has. An assessment happens
   * offline and a row with no delivery list reaches nobody until a reconcile runs — that is finding
   * 67's shape and it must not come back.
   */
  private evalLogRowIsCurrent(cur: any, ts: any): boolean {
    if (!cur || !cur._rev) { return false; }
    if (cur.timestamp === ts) { return true; }
    // NEWER WINS (finding 82). Two re-assessments of one child produced two separate RESPONSE
    // documents rather than two revisions of one, neither in conflict with the other, so no conflict
    // resolver was ever handed the pair; both flatten to this row id and the row simply kept whoever
    // wrote last. On the rig the later assessment lost to the earlier one and the child was graduated
    // on the earlier marks. Recency is the ruling design (`resolveResponseConflicts` and the server's
    // `eval-log-conflicts.js` both pick the newest `tangerineModifiedOn`) — it just had no reach here.
    //
    // Numbers only: a stamp of some other shape is not compared, and the row is written as before.
    return typeof cur.timestamp === 'number' && typeof ts === 'number' && cur.timestamp > ts;
  }

  /** True when a document already carries exactly this delivery list. */
  private hasAccessIds(doc: any, access: string[]): boolean {
    const held: string[] = Array.isArray(doc && doc.accessUserIds) ? doc.accessUserIds : [];
    return held.length === access.length && access.every(id => held.indexOf(id) !== -1);
  }

  /**
   * Give a class-scoped document (a register, or any response naming a class) the delivery list
   * of that class, IN PLACE, before it is saved. This is the reliable half of delivery: the
   * change feed is best-effort and login-armed, so a register saved before the feed attached — or
   * on a device where it never did — would reach no colleague. Stamping at save removes that
   * dependency for the writer's own documents.
   *
   * ⚠️ NEVER clobbers with an empty list. `accessIdsForClasses` returns [] for a class whose roster
   * has not loaded yet; writing that would ERASE an existing delivery list and strand the document.
   * Only widens/corrects when the class actually resolves to teachers and the list differs.
   */
  private async stampClassAccess(doc: any): Promise<void> {
    const classId = doc && doc.classId;
    if (!classId) { return; }
    const access = await this.accessIdsForClasses(classId);
    if (!access.length || this.hasAccessIds(doc, access)) { return; }
    doc.accessUserIds = access;
  }

  /**
   * Merge a response's conflicting revisions subtask by subtask, newest wins.
   *
   * ⚠️ Whole-document last-write-wins is the wrong rule here and was losing real work. Two
   * teachers sharing a class assess DIFFERENT subtasks of the same child, so the revisions do
   * not actually collide on most fields; CouchDB picking a winner discarded whichever subtasks
   * only the loser carried. Observed live: one revision held six scored subtasks, the other
   * four, and they disagreed on exactly one.
   *
   * So: union the inputs, and where both revisions carry the same input with different values,
   * take the one from the revision modified later. Only genuinely contested answers are
   * arbitrated, and nothing a teacher entered is dropped merely for being in the losing rev.
   *
   * The losing revisions are then removed, which is what stops the conflict reappearing on
   * every read. Returns the merged document, or the original when there was nothing to merge.
   */
  private async resolveResponseConflicts(doc: any): Promise<any> {
    const conflicts: string[] = (doc && doc._conflicts) || [];
    if (!conflicts.length) { return doc; }
    const db: any = await this.dashboard.getUserDB();

    // `tangerineModifiedOn` is stamped on EVERY local write by `UserDatabase.put`/`post`, as a
    // numeric `Date.now()` — so the newest revision wins, which is the rule. `atMs` rather than a
    // bare `Number()` only because a document old enough to predate that wrapper would fall through
    // to `lastModified`, and `lastModified` is an ISO string on some other document types.
    const timeOf = (d: any) => placementAtMs(d && (d.tangerineModifiedOn || d.lastModified));
    // Winner first, then every losing revision, oldest to newest: a later revision overwrites
    // an earlier one's value for the same input, and contributes any input nobody else has.
    const revisions: any[] = [doc];
    for (const rev of conflicts) {
      try { revisions.push(await db.get(doc._id, { rev })); } catch (e) { /* already gone */ }
    }
    revisions.sort((a, b) => timeOf(a) - timeOf(b));

    // Ties break on `_rev`, so two revisions stamped in the same millisecond pick the same winner on
    // every device. `>=` alone would return whichever one `db.get` happened to hand back last.
    const winner = revisions.reduce((a, b) => {
      const at = timeOf(b), held = timeOf(a);
      if (at !== held) { return at > held ? b : a; }
      return String(b._rev) > String(a._rev) ? b : a;
    }, revisions[0]);
    const merged = JSON.parse(JSON.stringify(winner));
    // ⚠️ A DIFFERENT WINNER IS ITSELF A CHANGE (finding 90). `changed` used to mean only "the union
    // added an input", so when every teacher scored the SAME subtask — the ordinary re-assessment —
    // nothing was added, nothing was written, and the newest assessment was discarded while the
    // losing branches were deleted anyway. The revision CouchDB happened to serve then became
    // permanent, and recency, which is the ruling design everywhere else, never applied at all.
    let changed = winner !== doc;
    for (const revision of revisions) {
      if (revision === winner) { continue; }
      for (const item of (revision.items || [])) {
        const target = (merged.items || []).find((i: any) => i.id === item.id);
        if (!target) { merged.items = (merged.items || []).concat([JSON.parse(JSON.stringify(item))]); changed = true; continue; }
        for (const input of (item.inputs || [])) {
          const held = (target.inputs || []).find((i: any) => i.name === input.name);
          // Present in the winner: the winner is the later revision, so its value stands.
          // Absent: this is work only the losing revision recorded, and it is kept.
          if (held) { continue; }
          target.inputs = (target.inputs || []).concat([JSON.parse(JSON.stringify(input))]);
          changed = true;
        }
      }
    }

    // Write against the CURRENT winning `_rev`, so the merge is an ordinary update of the
    // document rather than a third conflicting branch of it.
    merged._rev = doc._rev;
    // ⚠️ TAKE THE NEW `_rev` BACK OFF THE WRITE. PouchDB does not mutate the document it was
    // handed, so without this `merged` still carries the PRE-merge revision — and the caller
    // immediately passes it to `ensureResponseAccess`, whose put then fails with a 409 that is
    // swallowed. The dropped write is the delivery list, on a document that is conflicted because
    // it is SHARED, which is exactly the document that needs it.
    if (changed) {
      const saved: any = await this.dashboard.saveDoc(merged);
      if (saved && saved.rev) { merged._rev = saved.rev; }
    }
    for (const rev of conflicts) {
      try { await db.remove(doc._id, rev); } catch (e) { /* someone else resolved it */ }
    }
    return changed ? merged : doc;
  }

  /**
   * Give an assessment response the delivery list of the class it was taken in.
   *
   * ⚠️ The eval log is NOT enough. `variant-gate` decides which test a child may sit next
   * from `student.forms[variantId].response` — the assessment documents the roster carries —
   * and treats the log as a reporting concern. So a response that reaches only its author
   * leaves every other teacher of that class seeing a child with no attempts, and offering
   * her the first test in the ladder again. Two teachers sharing one ladder cannot agree
   * about a child until they hold the same responses.
   *
   * Per class, not per group: a different subject's class has different teachers, and this
   * grants nothing beyond the teachers already registered to teach these children.
   *
   * Writes only when the list actually changes. The write comes back through this same
   * changes feed, and the second pass computes the same list and stops.
   *
   * Returns the document AS STORED when it wrote one, so the caller can log the row from the same
   * revision a reader gets. Null when it wrote nothing — the caller's own copy is then still true.
   */
  private async ensureResponseAccess(doc: any, meta: any): Promise<any> {
    const classId = doc.classId || meta.classId;
    if (!classId) { return null; }
    const access = await this.accessIdsForClasses(classId);
    if (!access.length || this.hasAccessIds(doc, access)) { return null; }
    await this.dashboard.saveDoc(Object.assign({}, doc, { accessUserIds: access }));
    // ⚠️ RE-READ rather than patching `_rev` from the write. `put` rewrites `tangerineModifiedOn`,
    // `lastModified` and the device stamps too, and the row's `timestamp` is taken from the first of
    // those — so only the stored document knows what the row must claim to summarise.
    try { return await this.dashboard.getDoc(doc._id); } catch (e) { return null; }
  }

  /** The group (curriculum) a class teaches, as {id, label}. SEF registers one
   *  curriculum per class, which is what makes class and group interchangeable there;
   *  with several, the first is the class's primary. */
  private async groupOfClass(classId: string): Promise<{ id: string; label: string }> {
    if (!classId) { return { id: '', label: '' }; }
    let subs: any[] = [];
    try { subs = await this.listSubjects(classId); } catch (e) { subs = []; }
    return subs.length ? { id: subs[0].id, label: subs[0].label } : { id: '', label: '' };
  }

  /**
   * Where an assessment taken in `assessedClassId` sent this child — as a class id.
   *
   * ⚠️ THE DESTINATION IS PER LADDER, NOT "WHERE THE CHILD IS". A child taught per subject sits in
   * several groups at once, so "her current group" is not a single answer and reading the scalar
   * `classId` for it produced the wrong one. The question this answers is narrower and is the only
   * one the eval log can express on a row: within the SAME exclusive set as the group she was
   * assessed in, which group does she hold now. A Language result therefore cannot be given a
   * Maths destination, because the two declare different sets.
   *
   * The current holding is read through the FOLD (`currentClassIds`), so a move recorded only as a
   * placement row — an import, a hand correction, the other teacher of a shared class — is
   * reflected here, which reading the stored `classId` never did.
   *
   * Returns the assessed class itself — source == destination, "this result moved nobody" — when the
   * fold has been consulted and genuinely reports no move: the child holds nothing else in that set,
   * or has left the ladder. That is a computed answer and is safe to write.
   *
   * ⚠️ RETURNS null WHEN IT CANNOT COMPUTE, AND null IS NOT "SHE DID NOT MOVE". The two used to be
   * the same value, and that destroyed data: a device that has just re-onboarded (a new release uuid
   * logs it out, and the rebuilt database is empty for a while) reads no classes for the child, so
   * every restamp in that window rewrote a real promotion as "moved nobody". On 2026-08-15 six of six
   * rows in the roster test group lost their destination that way — recovered from the revision
   * history and the placement log. A caller that WRITES must skip null; a caller that is creating a
   * fresh row has nothing to lose and may fall back to the assessed class.
   *
   * There are THREE reads here and every one of them fails soft — the fold, the class-to-group
   * lookup, and the set lookup all answer empty rather than throwing. Guarding only the first leaves
   * the same bug alive one layer down, so each is checked before its emptiness is believed.
   */
  private async destinationClassFor(studentDoc: any, assessedClassId: string): Promise<string | null> {
    if (!assessedClassId) { return ''; }
    const assessedGroup = await this.groupNodeIdOf(assessedClassId);
    if (!assessedGroup) { return null; }                          // registration unreadable: unknown

    // ⚠️ THE FOLD ANSWERS WITH THE STALE ENROLMENT WHEN THE LOG CANNOT BE READ, and that answer is
    // not empty, so none of the guards below catch it. `ensurePlacementIndex` returns an EMPTY index
    // on a read failure — a missing or mid-rebuild `_design/tangy-class` kills both the view and its
    // fallback — and `currentClassIds` treats an empty index as "nobody ever moved" and hands back
    // the child's stored `classId`, which is her PRE-MOVE enrolment. Folding that says she is still
    // in the class she was assessed in, and the restamp writes the downgrade. Ask first: the moves
    // being unreadable is exactly the case where this method must say "unknown" rather than "no".
    if (!(await this.getPlacementStatus()).ok) { return null; }

    let current: string[] = [];
    try { current = await this.currentClassIds(studentDoc); } catch (e) { return null; }
    // An EMPTY fold is not evidence that she stayed put — it is the signature of a database that has
    // not finished repopulating. Say "unknown" and let the caller decide.
    if (!current.length) { return null; }

    // Resolved once and handed over as plain functions — `destinationInSet` is synchronous by the
    // same contract as the fold beside it.
    const groups = await this.groupLookup(current.concat([assessedClassId]));
    const sets = await this.setLookup(Array.from(groups.values()));

    // ⚠️ THE LOOKUPS FAIL THE SAME WAY THE FOLD DOES, AND SILENTLY. `groupNodeIdOf` swallows its
    // error and answers '' (:3277), so an unreadable class doc is indistinguishable from a class
    // with no group unless we look. If NOTHING she holds resolves to a group, we have not consulted
    // the ladder at all — we have failed to read it.
    if (!current.some((classId: string) => groups.get(classId))) { return null; }

    const dest = destinationInSet({
      assessedGroup,
      current,
      groupOf: (classId: string) => groups.get(classId) || '',
      setOf: (groupNodeId: string) => sets.get(groupNodeId) || null
    });
    if (dest) { return dest; }

    // `destinationInSet` answers '' for BOTH "she holds nothing else in this set" and "no set was
    // declared" — and the second is what a missing curriculum list looks like, because
    // `exclusiveSetOf` returns null when it cannot read one. Writing "moved nobody" on that basis is
    // the exact downgrade this method exists to prevent, so only trust the empty answer when the set
    // data actually loaded. A deployment that genuinely declares no sets has no ladder and therefore
    // no moves to lose; its rows simply keep what they were created with.
    if (!Array.from(sets.values()).some(s => s)) { return null; }
    return assessedClassId;
  }

  /** Write the destination group onto this student's log rows, ladder by ladder.
   *
   *  Promotion is a two-step affair: the form saves the response (we log it), then its
   *  on-submit moves the child by rewriting their registration. Only the second step
   *  knows where they went, so the destination is filled in when it happens.
   *
   *  ⚠️ EVERY LADDER IS RESTAMPED, EACH FROM ITS OWN ROWS. The previous version took the first row
   *  of any group other than the child's current one as "the group she just left" and stamped that
   *  group's whole history with the destination. With one group per child that is right; with a
   *  child in Maths AND Language it stamped the Language rows with the Maths destination, drawing a
   *  move on her report that never happened. Grouping the rows by the group they were taken in
   *  removes the guess entirely: a row's destination is decided only by rows like it.
   *
   *  Rows already carrying the destination are left alone, so this stays idempotent.
   */
  private async restampDestination(studentDoc: any): Promise<void> {
    const studentId = studentDoc && studentDoc._id;
    if (!studentId) { return; }

    const rows = await this.getEvalLog({ studentId });
    if (!rows.length) { return; }

    // One representative class per group assessed in: the rows of a group all name the same
    // ladder, so one destination lookup serves them all.
    const assessedClassByCurriculum = new Map<string, string>();
    for (const row of rows) {
      if (!row.curriculumId || assessedClassByCurriculum.has(row.curriculumId)) { continue; }
      assessedClassByCurriculum.set(row.curriculumId, row.classId || '');
    }

    const destByCurriculum = new Map<string, { id: string, label: string }>();
    for (const [curriculumId, assessedClassId] of assessedClassByCurriculum) {
      const destClassId = await this.destinationClassFor(studentDoc, assessedClassId);
      // Unknown (null) leaves this curriculum out of the map entirely, so the write loop below skips
      // its rows and whatever they already say survives. This is the whole fix: a restamp may correct
      // a destination, never downgrade one because the lookup came up empty.
      if (destClassId === null) { continue; }
      destByCurriculum.set(curriculumId, await this.groupOfClass(destClassId));
    }

    for (const row of rows) {
      const dest = destByCurriculum.get(row.curriculumId);
      if (!dest || !dest.id) { continue; }
      if (row.destinationCurriculumId === dest.id) { continue; }
      let cur: any = null;
      try { cur = await this.dashboard.getDoc(row._id); } catch (e) { continue; }
      const inputs = (cur && cur.items && cur.items[0] && cur.items[0].inputs) || [];
      const set = (name: string, label: string, value: any) => {
        const found = inputs.find((i: any) => i.name === name);
        if (found) { found.value = value; } else { inputs.push({ name, label, value }); }
      };
      set('destinationCurriculumId', 'Destination Group Id', dest.id);
      set('destinationCurriculumLabel', 'Destination Group', dest.label);
      try { await this.dashboard.saveDoc(cur); } catch (e) { console.warn('Teach eval log: restamping the destination of ' + row._id + ' failed (best effort): ' + (e && e.message)); }
    }
  }

  /** Flatten one curriculum response into per-subtask `student-log` rows. */
  private async logCurriculumResponse(doc: any, meta: any): Promise<void> {
    const curriculumId = doc.form.id;
    let list = this.evalLogClsCache.get(curriculumId);
    if (!list) {
      try {
        const html = await this.getCurriculaForms(curriculumId);
        list = (await new ClassUtils().createCurriculumFormsList(html)) || [];
      } catch (e) { list = []; }
      this.evalLogClsCache.set(curriculumId, list);
    }

    let results: any[] = [];
    try {
      const data = await this.transformResultSet([{ doc }], list, null);
      results = this.clean(data, undefined) || [];
    } catch (e) { return; }
    if (!results.length) { return; }

    const classId = meta.classId;
    const studentId = meta.id;
    const studentName = ((meta.student_name || '') + ' ' + (meta.student_surname || '')).trim();
    const classDoc = await this.getClassDoc(classId);
    const className = classDoc ? this.getClassLabel(classDoc) : '';
    const gradeId = classDoc ? this.getGradeId(classDoc) : '';
    const gradeLabel = classDoc ? this.getGradeLabel(classDoc) : '';
    let curriculumLabel = curriculumId;
    try { const info = await this.tangyFormsInfoService.getFormInfo(curriculumId); if (info) { curriculumLabel = info.title; } } catch (e) {}
    const ts = doc.tangerineModifiedOn || doc.lastModified || doc.timestamp || Date.now();
    const tsIso = new Date(ts).toISOString();
    // The same timestamp fields every other response doc carries, so a `student-log`
    // CSV lines up with a curriculum CSV column for column instead of having only its
    // own `timestamp`.
    const startDatetime = doc.startDatetime || tsIso;
    const lastModified = doc.lastModified || ts;
    // Source group = the group the assessment was taken in. Destination = where the
    // child sits now; identical until a promotion moves them, at which point the
    // registration change re-stamps these rows (see restampDestination).
    //
    // ⚠️ Read through `destinationClassFor`, NOT the stored `classId`. `classId` is an enrolment
    // LIST once a child is taught per subject, so the scalar read that used to be here handed an
    // array to a lookup expecting an id; and even when it held one value it was the pre-fold
    // enrolment, so a move recorded only as a placement row never reached this row at all.
    let currentClassId = classId;
    try {
      const stu = await this.dashboard.getDoc(studentId);
      // A row being CREATED has no destination to lose, so an unknown (null) answer falls back to the
      // assessed class as before. `restampDestination` corrects it when the move lands.
      currentClassId = (await this.destinationClassFor(stu, classId)) || classId;
    } catch (e) { /* registration unreadable — treat the assessed class as current */ }
    const dest = await this.groupOfClass(currentClassId);

    // ⚠️ Delivery list, for the same reason `logPlacement` carries one: two-way sync moves a
    // device's OWN documents, so a log row written by one teacher reaches the others of the
    // class only through the `accessUserIds` pull axis. Without this the rows sync perfectly
    // and never meet — the second teacher opens the child and sees no history, so the ladder
    // decides a next test from half the evidence. Union of the class she was assessed in and
    // the class she sits in now, because a promotion between the two hands her to a new
    // teacher who still needs everything that came before.
    const access = await this.accessIdsForClasses([classId, currentClassId]);

    // The form's own scoring-section formula is authoritative; the reporting engine is the fallback.
    //
    // `_score_percent` is preferred over `_score` because **`_score` does not carry its own scale**:
    // depending on the input type it is either a raw count or already a percentage, and the two cannot be
    // told apart without the denominator. The engine is last because this group declares no answer keys,
    // so it graded radio items as 0 -- indistinguishable from a real zero.
    //
    // NOT a matter of the order the suffixes are matched in: every pattern is `$`-anchored, so the
    // three names are mutually exclusive. The previous comment here claimed the ordering was load-bearing
    // and sent readers after the wrong invariant. See `scoring-triplet.ts` for the per-input-type table
    // and for the number-with-no-`max` NaN case, which is why `hasValue` rejects NaN.
    const has = hasValue;
    const ndByItem: any = scoreTripletsByItem(doc);

    // A re-sit is its own line, `_r2`, `_r3`..., numbered by the date each sitting of that section was
    // done; the first sitting keeps the line name it always had.
    let repeat = 1;
    if (isRepeat(doc)) {
      let siblings: any[] = [];
      try { siblings = ((await this.getResponsesByStudentId(studentId)) || []).map((r: any) => r.doc); } catch (e) {}
      repeat = repeatNumber(doc, siblings);
    }

    for (const r of results) {
      const itemId = r.formId;
      if (!itemId) { continue; }
      const nd = ndByItem[itemId] || {};
      // Numerator == the form's raw obtained score when present.
      const numeratorVal = resolveNumerator(nd);
      // Percentage: form's own value first; else recompute from the form's
      // score/denominator; else fall back to the engine.
      const percentage = resolvePercentage(nd, r);
      const inputs = [
        { name: 'timestamp', label: 'Timestamp', value: tsIso },
        { name: 'studentId', label: 'Student Id', value: studentId },
        { name: 'studentName', label: 'Student Name', value: studentName },
        { name: 'gradeId', label: 'Grade Id', value: gradeId },
        { name: 'gradeLabel', label: 'Grade', value: gradeLabel },
        { name: 'classId', label: 'Class Id', value: classId },
        { name: 'className', label: 'Class', value: className },
        { name: 'curriculumId', label: 'Subject Id', value: curriculumId },
        { name: 'curriculumLabel', label: 'Subject', value: curriculumLabel },
        // Source and destination on the SAME row, so one line of the log says where the
        // child was tested and where that result sent them — no move rows to join up.
        { name: 'sourceCurriculumId', label: 'Source Group Id', value: curriculumId },
        { name: 'sourceCurriculumLabel', label: 'Source Group', value: curriculumLabel },
        { name: 'destinationCurriculumId', label: 'Destination Group Id', value: dest.id || curriculumId },
        { name: 'destinationCurriculumLabel', label: 'Destination Group', value: dest.label || curriculumLabel },
        { name: 'itemId', label: 'Subtask Id', value: itemId },
        { name: 'itemTitle', label: 'Subtask', value: r.formTitle || '' },
        { name: 'score', label: 'Score', value: has(nd.score) ? nd.score : (r.score != null ? r.score : '') },
        { name: 'numerator', label: 'Numerator', value: numeratorVal != null ? numeratorVal : (r.totalCorrect != null ? r.totalCorrect : '') },
        { name: 'denominator', label: 'Denominator', value: has(nd.denominator) ? nd.denominator : (r.maxValueAnswer != null ? r.maxValueAnswer : '') },
        { name: 'percentage', label: 'Percentage', value: percentage != null ? Math.round(percentage) : '' },
        { name: 'startDatetime', label: 'Started', value: startDatetime },
        { name: 'lastModified', label: 'Last Modified', value: new Date(lastModified).toISOString() },
        { name: 'sourceResponseId', label: 'Source Response Id', value: doc._id },
        { name: 'repeat', label: 'Repeat', value: repeat },
        { name: 'repeatOf', label: 'Repeat Of', value: doc.repeatOf || '' },
      ];
      const logId = evalLogId(studentId, curriculumId, itemId, repeat);
      const logDoc: any = {
        _id: logId, collection: 'TangyFormResponse', type: 'student-log',
        form: { id: 'student-log', title: 'Student Log' },
        studentId, classId, curriculumId, itemId, timestamp: ts, tangerineModifiedOn: ts,
        // Doc-level timestamps mirroring a normal response doc, so anything that sorts
        // or exports by startDatetime/lastModified treats a log row like any other row.
        startDatetime, lastModified,
        complete: true, accessUserIds: access,
        items: [{ id: 'item1', title: 'Student Log', inputs }],
      };
      try {
        const cur: any = await this.dashboard.getDoc(logId);
        if (this.evalLogRowIsCurrent(cur, ts)) { continue; }
        if (cur && cur._rev) { logDoc._rev = cur._rev; }
      } catch (e) { /* new */ }
      try { await this.dashboard.saveDoc(logDoc); } catch (e) { console.warn('Teach eval log: saving row ' + logId + ' failed (best effort): ' + (e && e.message)); }
    }
  }

  // ── usage log ──────────────────────────────────────────────────────────────
  //
  // App-usage telemetry as flat `usage-log` docs, shaped exactly like the
  // `student-log` rows above (one `items[0].inputs` list of {name,label,value}) so it
  // needs NO new CouchDB view — `tangy-class/responsesByFormId` keys on `form.id` — and
  // exports to CSV through the same path as every other response.
  //
  // Four event types, ONE row per event: `login`, `session`, `report-view`,
  // `activity-view`. Deliberately NOT tracked: per-child rows, per-item clicks, band
  // filters, abandoned assessments, group opens (a report or activity row already names
  // the group), sync, and language switches.
  //
  // Every label is resolved at WRITE time — a reader must never have to join a usage row
  // back to forms.json or the class registry to find out that `form-52ea0c44` is
  // "3Kusimbua".

  /** Identity + build metadata, cached: it cannot change without a reload. */
  private usageIdentity: any = null;

  /** Who and what build this is: `{username, userId, deviceId, groupId, buildId,
   *  buildChannel, releaseUuid, tangerineVersion, versionTag}`. Public because the group
   *  JS derives its `login` event by comparing this against what it stored on the last
   *  boot. */
  async getUsageIdentity(): Promise<any> {
    if (this.usageIdentity) { return this.usageIdentity; }
    const id: any = {
      username: '', userId: '', deviceId: '', groupId: '',
      buildId: '', buildChannel: '', releaseUuid: '',
      tangerineVersion: '', versionTag: '',
    };
    try {
      const db: any = await this.dashboard.getUserDB();
      id.username = db.username || '';
      id.userId = db.userId || '';
      id.groupId = db.groupId || '';
      id.buildId = db.buildId || '';
      id.buildChannel = db.buildChannel || '';
    } catch (e) { /* pre-login: leave blank rather than dropping the row */ }
    // NOT from the UserDatabase: on syncProtocol 1 `getUserDatabase()` passes '' for the
    // device id (that path has no use for it), so reading it there yields an empty column
    // on every row. The device doc is the real source, and it is what Settings shows.
    try {
      const dev: any = await this.deviceService.getDevice();
      id.deviceId = (dev && dev._id) || '';
    } catch (e) { /* unregistered device */ }
    // The app's own version, exactly as Settings shows it: "Tangerine Version" is the
    // platform build and "Version Tag" is the release the group cut. `release-pwa` writes
    // both into the release's assets, so they identify the deployment a row came from far
    // better than the release uuid alone.
    try { id.tangerineVersion = await this.deviceService.getTangerineVersion(); } catch (e) {}
    try { id.versionTag = await this.deviceService.getVersionTag(); } catch (e) {}
    // The release uuid is not held anywhere in the app — it only exists in the URL the
    // release was published under (…/pwas/<group>/<uuid>/app/). Read it from there.
    try {
      const m = String(location.pathname || '').match(/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i);
      id.releaseUuid = m ? m[1] : '';
    } catch (e) { /* no location (tests) */ }
    this.usageIdentity = id;
    return id;
  }

  /**
   * Write (or update) one usage row. Returns the doc `_id` so a caller can close a row
   * it opened earlier — pass that `_id` back as `docId` and the row is patched in place
   * rather than duplicated. That is how a `session` gets its end time.
   *
   * Best effort throughout: telemetry must never cost the teacher their place, so every
   * failure is swallowed exactly like the eval-log writes above.
   */
  async logUsage(event: {
    type: 'login' | 'session' | 'report-view' | 'activity-view' | string,
    docId?: string,
    startedAt?: number, endedAt?: number, seconds?: number,
    curriculumId?: string, curriculumLabel?: string, classId?: string,
    report?: string,
    feedbackId?: string, tag?: string, tagLabel?: string, title?: string,
    formId?: string, formItem?: string, percentile?: any,
  }): Promise<string> {
    const startedAt = event.startedAt || Date.now();
    const endedAt = event.endedAt || 0;
    const ts = endedAt || startedAt;
    const seconds = event.seconds != null
      ? Math.max(0, Math.round(Number(event.seconds)))
      : (endedAt ? Math.max(0, Math.round((endedAt - startedAt) / 1000)) : '');

    const who = await this.getUsageIdentity();
    const classId = event.classId || '';
    let className = '', gradeId = '', gradeLabel = '';
    if (classId) {
      try {
        const classDoc = await this.getClassDoc(classId);
        if (classDoc) {
          className = this.getClassLabel(classDoc);
          gradeId = this.getGradeId(classDoc);
          gradeLabel = this.getGradeLabel(classDoc);
        }
      } catch (e) { /* registration unreadable — the ids still carry the row */ }
    }
    const curriculumId = event.curriculumId || '';
    let curriculumLabel = event.curriculumLabel || '';
    if (curriculumId && !curriculumLabel) {
      try { const info = await this.tangyFormsInfoService.getFormInfo(curriculumId); if (info) { curriculumLabel = info.title; } } catch (e) {}
      if (!curriculumLabel) { curriculumLabel = curriculumId; }
    }

    // Device-local date and time alongside the ISO timestamp: a UTC-only row cannot
    // answer "when in the school day was this used", which is most of the point.
    const d = new Date(ts);
    const pad = (n: number) => (n < 10 ? '0' + n : String(n));
    const localDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const localTime = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

    const inputs = [
      { name: 'type', label: 'Event Type', value: event.type || '' },
      { name: 'timestamp', label: 'Timestamp', value: new Date(ts).toISOString() },
      { name: 'localDate', label: 'Date (device)', value: localDate },
      { name: 'localTime', label: 'Time (device)', value: localTime },
      { name: 'username', label: 'Username', value: who.username },
      { name: 'userId', label: 'User Id', value: who.userId },
      { name: 'deviceId', label: 'Device Id', value: who.deviceId },
      { name: 'groupId', label: 'Group Id', value: who.groupId },
      { name: 'gradeId', label: 'Grade Id', value: gradeId },
      { name: 'gradeLabel', label: 'Grade', value: gradeLabel },
      { name: 'classId', label: 'Class Id', value: classId },
      { name: 'className', label: 'Class', value: className },
      { name: 'curriculumId', label: 'Group Id (level)', value: curriculumId },
      { name: 'curriculumLabel', label: 'Group (level)', value: curriculumLabel },
      { name: 'report', label: 'Report', value: event.report || '' },
      { name: 'tag', label: 'Activity Kind', value: event.tag || '' },
      { name: 'tagLabel', label: 'Activity Kind Label', value: event.tagLabel || '' },
      { name: 'title', label: 'Title', value: event.title || '' },
      { name: 'feedbackId', label: 'Feedback Id', value: event.feedbackId || '' },
      { name: 'formId', label: 'Form Id', value: event.formId || '' },
      { name: 'formItem', label: 'Form Item', value: event.formItem || '' },
      { name: 'percentile', label: 'Score Range', value: event.percentile != null ? String(event.percentile) : '' },
      { name: 'startDatetime', label: 'Started', value: new Date(startedAt).toISOString() },
      { name: 'endDatetime', label: 'Ended', value: endedAt ? new Date(endedAt).toISOString() : '' },
      { name: 'seconds', label: 'Seconds', value: seconds },
      { name: 'appVersion', label: 'Tangerine Version', value: who.tangerineVersion },
      { name: 'versionTag', label: 'Version Tag', value: who.versionTag },
      { name: 'releaseUuid', label: 'Release', value: who.releaseUuid },
      { name: 'buildId', label: 'Build Id', value: who.buildId },
      { name: 'buildChannel', label: 'Build Channel', value: who.buildChannel },
    ];

    // ⚠️ NO IDENTITY IN THE ID. It used to carry `who.deviceId` with `usageSeq` breaking a
    // same-millisecond tie -- unique per device, and `usageSeq` restarts at 1 on every app start. Every
    // APK in the field reported the SAME device id, so 821 tablets shared one namespace and two of them
    // opening a session in the same millisecond minted a byte-identical id and forked at generation 1.
    // Measured on SEF prod: 6,524 of 6,863 conflicted documents were usage-log rows.
    //
    // The device id itself is fixed (`device.service.ts getDevice`), but an id's uniqueness must not
    // depend on a value nothing guarantees to be unique. Identity is already ON the row, as the
    // `deviceId`/`userId`/`username` inputs, which is where readers look for it. `startedAt` stays for
    // time ordering and `type` for the range scans that read these by prefix.
    const _id = event.docId
      || `usage-log_${event.type}_${startedAt}_${UUID()}`;
    const doc: any = {
      _id, collection: 'TangyFormResponse', type: 'usage-log',
      form: { id: 'usage-log', title: 'Usage Log' },
      eventType: event.type, classId, curriculumId,
      timestamp: ts, tangerineModifiedOn: ts,
      startDatetime: new Date(startedAt).toISOString(),
      lastModified: new Date(ts).toISOString(),
      // Only a row with an end time is complete. A session killed with the app stays
      // incomplete, which is exactly how the data should read.
      complete: !!endedAt,
      items: [{ id: 'item1', title: 'Usage Log', inputs }],
    };
    if (event.docId) {
      try {
        const cur: any = await this.dashboard.getDoc(event.docId);
        if (cur && cur._rev) { doc._rev = cur._rev; }
      } catch (e) { /* gone — write it fresh under the same id */ }
    }
    try { await this.dashboard.saveDoc(doc); } catch (e) { console.warn('Teach usage log: saving ' + _id + ' failed (best effort): ' + (e && e.message)); }
    return _id;
  }


  /** Read flat `usage-log` rows, each as a plain {name:value} object, newest first.
   *  Filter by `type` and/or a `since` epoch-ms. */
  async getUsageLog(opts: { type?: string, since?: number } = {}): Promise<any[]> {
    let db: any;
    try { db = await this.dashboard.getUserDB(); } catch (e) { return []; }
    let rows: any[] = [];
    try {
      const res = await db.query('tangy-class/responsesByFormId', { key: 'usage-log', include_docs: true });
      rows = (res.rows || []).map((r: any) => r.doc);
    } catch (e) { return []; }
    const flat = rows
      .filter((d: any) => d && !isArchived(d)
        && (!opts.type || d.eventType === opts.type)
        && (!opts.since || (Number(d.timestamp) || 0) >= opts.since))
      .map((d: any) => {
        const o: any = { _id: d._id, timestamp: d.timestamp, complete: d.complete };
        ((d.items && d.items[0] && d.items[0].inputs) || []).forEach((inp: any) => { o[inp.name] = inp.value; });
        return o;
      });
    flat.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return flat;
  }

  // ── placement log ──────────────────────────────────────────────────────────
  //
  // Moving a child between groups, as an append-only form. See
  // `docs/roster/08-PLACEMENT-LOG.md` for the whole contract; the short version:
  //
  //   current placement = the latest row for (student, groupNodeId),
  //                       else the student's own `classId`
  //
  // A group with no placement rows behaves EXACTLY as it did before, which is what makes
  // this safe to put in the core facade: generic Teach is untouched, and any custom app
  // opts in by writing rows and nothing else.
  //
  // WHY IT EXISTS. Placement lived on the student core, those docs are `rosterOwned` and
  // `_design/roster-guard` refuses every non-admin write to them, so a teacher's move was
  // written locally, REFUSED AT PUSH, and never left the tablet. Two teachers sharing a
  // class saw the same children in different groups. `_bulk_docs` returns 2xx with the
  // per-doc `forbidden` in the BODY, so the sync reported success and the couch log was
  // clean. Rows are teacher-created, so the guard never sees them.
  //
  // ⚠️ STRICT, NOT BEST EFFORT. `logUsage` swallows every failure on purpose — telemetry
  // must never cost the teacher their place. A swallowed placement write means a child
  // silently does not move, which is the bug this replaces. This one throws.

  private placementSeq = 0;
  private placementIndex: Map<string, any> | null = null;
  // The `update_seq` the cached index was built at. See ensurePlacementIndex.
  private placementIndexSeq: any = null;
  private placementIndexCheckedAt = 0;
  // `fromClassId` -> group, resolved with the index rather than per folded class.
  private placementOriginGroups: Map<string, string> | null = null;
  // Why the last placement READ produced nothing. See getPlacementStatus.
  private placementReadFailure: string | null = null;
  private placementIndexFailed = false;

  /**
   * Write one placement row. Append-only: never edits or deletes a previous row.
   *
   * ⚠️ Stamps `accessUserIds` from the DESTINATION class's teacher list. Two-way sync
   * only moves a device's own documents; a row reaches the other teachers of the class
   * through the `accessUserIds` pull axis, which is always on. Without this stamp the
   * rows sync perfectly and never meet.
   */
  async logPlacement(move: {
    studentId: string,
    groupNodeId: string,
    toClassId: string,
    fromClassId?: string,
    at?: number,
    reason?: string,
    effectiveDate?: string,
    note?: string,
    leave?: boolean,
  }): Promise<string> {
    if (!move || !move.studentId) { throw new Error('logPlacement: studentId is required'); }
    if (!move.toClassId && !move.leave) { throw new Error('logPlacement: toClassId is required'); }
    // ⚠️ The fold is per group. Without a groupNodeId a row cannot say WHICH enrolment it
    // replaces, and applying it to the whole list would unenrol the child from every
    // other subject as a side effect of being moved in one.
    if (!move.groupNodeId) { throw new Error('logPlacement: groupNodeId is required'); }

    // The moment, explicitly. `startUnixtime` is response-CREATION time on the device
    // clock and cannot order this log; the reconciler tie-breaks on server receipt order.
    const at = move.at || Date.now();
    const who = await this.getUsageIdentity();

    const from = await this.describeClass(move.fromClassId || '');
    const to = await this.describeClass(move.toClassId);
    const student = await this.classForm.getResponse(move.studentId);
    const studentName = student
      ? [this.getField(student, 'first_name'), this.getField(student, 'last_name')]
          .filter(x => x).join(' ') || this.getField(student, 'student_name') || ''
      : '';

    const d = new Date(at);
    const pad = (n: number) => (n < 10 ? '0' + n : String(n));

    const inputs = [
      { name: 'studentId', label: 'Student Id', value: move.studentId },
      { name: 'studentName', label: 'Student', value: studentName || '' },
      { name: 'groupNodeId', label: 'Group Node Id', value: move.groupNodeId },
      { name: 'groupLabel', label: 'Group', value: to.groupLabel },
      { name: 'fromClassId', label: 'From Class Id', value: move.fromClassId || '' },
      { name: 'fromClassLabel', label: 'From Class', value: from.classLabel },
      { name: 'fromGroupLabel', label: 'From Group', value: from.groupLabel },
      { name: 'toClassId', label: 'To Class Id', value: move.toClassId },
      { name: 'toClassLabel', label: 'To Class', value: to.classLabel },
      { name: 'toGroupLabel', label: 'To Group', value: to.groupLabel },
      { name: 'reason', label: 'Reason', value: move.reason || '' },
      { name: 'effectiveDate', label: 'Effective Date', value: move.effectiveDate || '' },
      { name: 'note', label: 'Note', value: move.note || '' },
      { name: 'at', label: 'Moved At', value: new Date(at).toISOString() },
      { name: 'localDate', label: 'Date (device)', value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` },
      { name: 'localTime', label: 'Time (device)', value: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` },
      { name: 'by', label: 'Moved By (User Id)', value: who.userId },
      { name: 'byUsername', label: 'Moved By', value: who.username },
      { name: 'deviceId', label: 'Device Id', value: who.deviceId },
      { name: 'gradeId', label: 'Grade Id', value: to.gradeId },
      { name: 'gradeLabel', label: 'Grade', value: to.gradeLabel },
      { name: 'schoolId', label: 'School Id', value: to.schoolId },
      { name: 'appVersion', label: 'Tangerine Version', value: who.tangerineVersion },
      { name: 'versionTag', label: 'Version Tag', value: who.versionTag },
      { name: 'releaseUuid', label: 'Release', value: who.releaseUuid },
      { name: 'buildId', label: 'Build Id', value: who.buildId },
      { name: 'buildChannel', label: 'Build Channel', value: who.buildChannel },
    ];

    const _id = `placement-log_${move.studentId}_${at}_${++this.placementSeq}`;
    const doc: any = {
      _id, collection: 'TangyFormResponse', type: 'placement-log',
      form: { id: 'placement-log', title: 'Placement Log' },
      studentId: move.studentId, groupNodeId: move.groupNodeId,
      fromClassId: move.fromClassId || '', toClassId: move.toClassId,
      // `at` is the ordering key and is duplicated at the top level so a Mango selector
      // and the server reconciler can read it without walking the inputs.
      at, timestamp: at, tangerineModifiedOn: at,
      startDatetime: new Date(at).toISOString(),
      lastModified: new Date(at).toISOString(),
      complete: true,
      // Both ends of the move: the teachers she is going to, and the ones she is leaving,
      // who need the row to know she is gone. One rule, shared with every other writer.
      accessUserIds: await this.accessIdsForClasses([move.toClassId, move.fromClassId]),
      items: [{ id: 'item1', title: 'Placement Log', inputs }],
    };
    // No try/catch: a failed placement write must reach the teacher.
    await this.dashboard.saveDoc(doc);
    this.placementIndex = null;
    this.placementOriginGroups = null;
    this.placementIndexCheckedAt = 0;
    return _id;
  }

  /**
   * The reasons a teacher can pick when a learner leaves a class: `teachProperties.studentLeaveReasons`,
   * else Transferred only.
   * @returns `[{ id, label }]`
   */
  async getLeaveReasons(): Promise<{ id: string, label: string }[]> {
    let list: any = null;
    try { list = (((await this.appConfigService.getAppConfig()).teachProperties || {}) as any).studentLeaveReasons; } catch (e) { list = null; }
    const out = (Array.isArray(list) ? list : [])
      .filter((r: any) => r && r.id)
      .map((r: any) => ({ id: String(r.id), label: String(r.label || r.id) }));
    return out.length ? out : [{ id: 'transferred', label: 'Transferred' }];
  }

  /**
   * A learner leaves a class: a placement row leaving the class for no class.
   * The learner stays on registers dated on or before `effectiveDate` (their last day).
   * @param l.studentId the learner
   * @param l.classId the class they leave
   * @param l.reason an id from getLeaveReasons
   * @param l.effectiveDate last day in the class, YYYY-MM-DD
   * @param l.note optional, e.g. the school they went to
   * @returns the placement row id
   */
  async leaveClass(l: { studentId: string, classId: string, reason: string, effectiveDate: string, note?: string }): Promise<string> {
    if (!l || !l.classId) { throw new Error('leaveClass: classId is required'); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(l.effectiveDate || '')) { throw new Error('leaveClass: effectiveDate must be YYYY-MM-DD'); }
    if (!(await this.getLeaveReasons()).some(r => r.id === l.reason)) { throw new Error('leaveClass: unknown reason ' + l.reason); }
    return this.logPlacement({
      studentId: l.studentId, groupNodeId: (await this.groupNodeIdOf(l.classId)) || l.classId,
      fromClassId: l.classId, toClassId: '', leave: true, reason: l.reason,
      effectiveDate: l.effectiveDate, note: l.note || ''
    });
  }

  /**
   * Undo a leave: a placement row putting the learner back into the class.
   * @param u.studentId the learner
   * @param u.classId the class they return to
   * @returns the placement row id
   */
  async undoLeave(u: { studentId: string, classId: string }): Promise<string> {
    return this.logPlacement({
      studentId: u.studentId, groupNodeId: (await this.groupNodeIdOf(u.classId)) || u.classId,
      toClassId: u.classId, reason: 'leave-undone'
    });
  }

  /**
   * The learner's current leave from a class, or null when the latest row for that class is not one.
   * @param studentId the learner
   * @param classId the class
   * @returns `{ reason, label, effectiveDate, note }` or null
   */
  async getLeave(studentId: string, classId: string): Promise<{ reason: string, label: string, effectiveDate: string, note: string } | null> {
    const row = this.latestRowFor(await this.getPlacementLog({ studentId }), studentId, classId);
    if (!this.isLeaveRow(row, classId)) { return null; }
    const known = (await this.getLeaveReasons()).find(r => r.id === row.reason);
    return { reason: row.reason || '', label: known ? known.label : (row.reason || ''), effectiveDate: row.effectiveDate || '', note: row.note || '' };
  }

  /**
   * Learners who left a class and whose last day is on or after `date`.
   * @param classId the class
   * @param date register date, YYYY-MM-DD
   * @returns student ids
   */
  async leftOn(classId: string, date: string): Promise<string[]> {
    const log = await this.getPlacementLog();
    const ids = Array.from(new Set(log.map((r: any) => r.studentId)));
    return ids.filter(id => {
      const row = this.latestRowFor(log, id, classId);
      return this.isLeaveRow(row, classId) && (row.effectiveDate || '') >= date;
    });
  }

  /** Whether a placement row is a leave from this class: out of it, to no class. */
  private isLeaveRow(row: any, classId: string): boolean {
    return !!row && row.fromClassId === classId && !row.toClassId;
  }

  /** The latest placement row for one learner that moves them into or out of a class. */
  private latestRowFor(log: any[], studentId: string, classId: string): any {
    let best: any = null;
    (log || []).forEach((r: any) => {
      if (r.studentId !== studentId || (r.fromClassId !== classId && r.toClassId !== classId)) { return; }
      if (!best || (r.at || 0) > (best.at || 0)
        || ((r.at || 0) === (best.at || 0) && String(r._id) > String(best._id))) { best = r; }
    });
    return best;
  }

  /** Labels and delivery list for a class id, all resolved at WRITE time so a reader
   *  never joins a row back to `forms.json` or the class registry. */
  private async describeClass(classId: string): Promise<any> {
    const out = {
      classLabel: '', groupLabel: '', gradeId: '', gradeLabel: '', schoolId: '',
      teacherProfileIds: [] as string[],
      // ⚠️ null, not [] — absent must stay distinguishable from an empty answer, because
      // `accessIdsForClasses` treats the two differently (finding 66).
      accessUserIds: null as string[] | null,
    };
    if (!classId) { return out; }
    let doc: any = null;
    try { doc = await this.getClassDoc(classId); } catch (e) { doc = null; }
    if (!doc) { return out; }
    try { out.classLabel = this.getClassLabel(doc); } catch (e) {}
    try { out.gradeId = this.getGradeId(doc); } catch (e) {}
    try { out.gradeLabel = this.getGradeLabel(doc); } catch (e) {}
    out.schoolId = doc.schoolId || '';
    if (Array.isArray(doc.teacherProfileIds)) { out.teacherProfileIds = doc.teacherProfileIds.slice(); }
    if (Array.isArray(doc.accessUserIds)) { out.accessUserIds = doc.accessUserIds.slice(); }
    const a = await this.dashboard.getGroupAnnotation(doc.groupNodeId || '');
    out.groupLabel = (a && a.groupLabel) || '';
    return out;
  }

  /**
   * A value that CHANGES whenever the records database has changed, and is stable when it has not.
   *
   * WHY THE FACADE OWNS THIS. Content needed it and there was no method for it, so the SEF app
   * reached through to `api.dashboard.getUserDB()` and then sniffed `db.info ? db.info() : db.db.info()`
   * to cope with the wrapper. `dashboard` is `private` in TypeScript only — nothing enforces it at
   * runtime — so any `DashboardService` refactor breaks that content, and breaks it QUIETLY: its
   * `dbChanged()` returns false on error, false means "nothing changed", and the caches then serve a
   * stale roster forever. A caching helper whose failure mode is "keep the old answer" must not be
   * built on a private field.
   *
   * `null` when it cannot be read — the caller decides what that means, rather than being handed a
   * value that silently claims nothing changed. Core folds use the same `update_seq`.
   */
  /**
   * Forget cached group annotations (order / intake / markerColor / exclusiveSet).
   *
   * For content to call after it updates the curriculum list: a CHCP update swaps the JSON under a
   * running app, and an index built before it keeps deciding placements from the previous list for
   * the whole session. Core also calls it at login, which is the other point the list can differ
   * from what is cached.
   */
  invalidateGroupAnnotations(): void {
    this.dashboard.invalidateGroupAnnotations();
  }

  async changeToken(): Promise<any> {
    try {
      const db: any = await this.dashboard.getUserDB();
      // `UserDatabase` wraps PouchDB and does not surface `info()` on its type.
      const info = await (db.info ? db.info() : db.db.info());
      return info && info.update_seq != null ? info.update_seq : null;
    } catch (e) { return null; }
  }

  /** Every placement row, newest first, flattened to {name:value} plus the metadata. */
  async getPlacementLog(opts: { studentId?: string, groupNodeId?: string } = {}): Promise<any[]> {
    let db: any;
    // ⚠️ AN EMPTY RESULT MUST NOT MEAN "SHE NEVER MOVED". Both returns below hand back the same
    // `[]` a child with no moves produces, and every fold treats that as "keep the enrolment as
    // imported" — a confidently wrong roster, the exact failure the log was built to remove. The
    // shape stays `[]` so no caller changes; the REASON is recorded for getPlacementStatus.
    try { db = await this.dashboard.getUserDB(); } catch (e) {
      this.placementReadFailure = 'database-unavailable'; return [];
    }
    let rows: any[] = [];
    try {
      const res = await db.query('tangy-class/responsesByFormId', { key: 'placement-log', include_docs: true });
      rows = (res.rows || []).map((r: any) => r.doc);
    } catch (e) { this.placementReadFailure = 'view-unavailable'; return []; }
    this.placementReadFailure = null;
    const flat = rows
      .filter((d: any) => d && !isArchived(d)
        && (!opts.studentId || d.studentId === opts.studentId)
        && (!opts.groupNodeId || d.groupNodeId === opts.groupNodeId))
      .map((d: any) => {
        const o: any = { _id: d._id, at: Number(d.at) || 0, timestamp: d.timestamp };
        ((d.items && d.items[0] && d.items[0].inputs) || []).forEach((inp: any) => { o[inp.name] = inp.value; });
        // ⚠️ RESTORE THE NUMERIC `at`. The form stores it as an ISO string in its own input, so the
        // loop above overwrites the epoch number copied from the document. That went unnoticed because
        // ISO strings happen to compare correctly against each other, so ordering still worked — but
        // `placementIndexFromView` yields a NUMBER for the same field, and one path handing out numbers
        // while the other hands out strings is a comparison waiting to be got wrong.
        o.at = Number(d.at) || Number(new Date(o.at)) || 0;
        return o;
      });
    flat.sort((a, b) => (b.at || 0) - (a.at || 0));
    return flat;
  }

  /**
   * Whether the placement log could be READ, and how many moves it holds.
   *
   * `ok: false` means every roster this fold produced is the enrolment AS IMPORTED — not wrong
   * on purpose, just unfolded, because the moves could not be read. A custom app should warn
   * rather than present it as current; showing a stale group with no signal is worse than
   * showing nothing. `ok: true, moves: 0` is the ordinary "nobody has moved yet" answer.
   *
   * Deliberately does not throw and does not read anything itself: it reports the state of the
   * most recent fold, so calling it after a listing costs nothing.
   */
  async getPlacementStatus(): Promise<{ ok: boolean, reason: string, moves: number }> {
    const index = await this.ensurePlacementIndex();
    return {
      ok: !this.placementIndexFailed,
      reason: this.placementIndexFailed ? (this.placementReadFailure || 'unknown') : '',
      moves: index.size
    };
  }

  /**
   * `studentId::groupNodeId` -> the winning row.
   *
   * ⚠️ CACHED AGAINST THE DATABASE'S `update_seq`, NOT just per boot. Invalidating only in
   * `logPlacement` cached away the entire point of the log: a row this device WROTE was seen
   * immediately, and a row it PULLED from the other teacher was ignored until the next boot.
   * Two teachers each saw their own moves and none of each other's — the same symptom as the
   * original guard bug, from the opposite cause. Anything that arrives by sync must invalidate.
   *
   * `update_seq` is one cheap `info()` per fold and changes on every write and every pulled
   * document, which is exactly the trigger wanted; a placement row cannot land without it moving.
   *
   * Ordering is by the explicit `at`, and a tie falls back to the document id, which
   * embeds `at` and a per-session sequence. That is a LOCAL tie-break only — the server
   * reconciler is authoritative and breaks ties on receipt order, which is monotonic and
   * single-sourced where a device clock is not.
   */
  private async ensurePlacementIndex(force = false): Promise<Map<string, any>> {
    // A boot pass folds every class of every group in the grade — one `info()` each, and
    // `update_seq` cannot have moved between two of them in the same tick. Re-check at most
    // every SEQ_CHECK_MS; a sync landing inside that window is picked up on the next fold.
    const SEQ_CHECK_MS = 1500;
    const now = Date.now();
    if (!force && this.placementIndex && (now - this.placementIndexCheckedAt) < SEQ_CHECK_MS) {
      return this.placementIndex;
    }
    let seq: any = null;
    try {
      const db: any = await this.dashboard.getUserDB();
      // `UserDatabase` wraps PouchDB and does not surface `info()` on its type.
      seq = (await (db.info ? db.info() : db.db.info())).update_seq;
    } catch (e) { seq = null; }
    this.placementIndexCheckedAt = now;
    if (!force && this.placementIndex && seq !== null && seq === this.placementIndexSeq) {
      return this.placementIndex;
    }
    this.placementIndexSeq = seq;
    this.placementOriginGroups = null;
    const fromView = await this.placementIndexFromView();
    if (fromView) {
      this.placementIndexFailed = false;
      this.placementIndex = fromView;
      this.placementOriginGroups = await this.originGroups(fromView);
      return fromView;
    }
    const index = new Map<string, any>();
    const rows = await this.getPlacementLog();
    // ⚠️ THE FALLBACK IS NOT REALLY A FALLBACK: both paths read the SAME `_design/tangy-class`
    // (`placementByGroupStudent` here, `responsesByFormId` there), so a missing or mid-rebuild
    // design doc kills both — a recorded failure in this project, which is why
    // `ensureClassDesignDoc()` exists. When both fail, do NOT cache the empty index: caching it
    // latches "nobody ever moved" for SEQ_CHECK_MS and every fold in that window answers wrongly
    // with no way to notice. Leaving it null costs one retry per fold and self-heals.
    if (this.placementReadFailure) {
      this.placementIndexFailed = true;
      this.placementIndex = null;
      this.placementIndexSeq = null;
      this.placementIndexCheckedAt = 0;
      this.placementOriginGroups = null;
      return index;
    }
    this.placementIndexFailed = false;
    // getPlacementLog is newest-first, so the FIRST row seen for a key wins.
    rows.forEach(r => {
      if (!r.studentId || !r.groupNodeId) { return; }
      const key = `${r.studentId}::${r.groupNodeId}`;
      const held = index.get(key);
      if (!held || (r.at || 0) > (held.at || 0)
        || ((r.at || 0) === (held.at || 0) && String(r._id) > String(held._id))) {
        index.set(key, r);
      }
    });
    this.placementIndex = index;
    this.placementOriginGroups = await this.originGroups(index);
    return index;
  }

  /**
   * The winners, straight out of `placementByGroupStudent`.
   *
   * The index has already done the fold, so this reads a three-element array per (group, student)
   * and NO documents. That matters on a low-spec tablet: the fallback below asks
   * `responsesByFormId` for every placement row with `include_docs`, then parses each document's
   * inputs — fine at twenty rows, and the wrong shape for a year of moves across a school.
   *
   * Returns null when the view is not there — a device still on a release whose design doc predates
   * version 33. Not an error: the caller falls back to the scan, which gives the same answer.
   */
  private async placementIndexFromView(): Promise<Map<string, any> | null> {
    await this.ensureClassDesignDoc();
    let db: any;
    try { db = await this.dashboard.getUserDB(); } catch (e) { return null; }
    let res: any;
    try {
      res = await db.query('tangy-class/placementByGroupStudent', { group_level: 2 });
    } catch (e) { return null; }
    const index = new Map<string, any>();
    (res.rows || []).forEach((r: any) => {
      const key = r.key || [];
      const value = r.value || [];
      const groupNodeId = key[0];
      const studentId = key[1];
      if (!groupNodeId || !studentId || !value.length) { return; }
      index.set(`${studentId}::${groupNodeId}`, {
        _id: value[1], at: value[0], toClassId: value[2] || '', fromClassId: value[3] || '',
        studentId, groupNodeId
      });
    });
    return index;
  }

  /**
   * Where this child is now, as class ids — the student's own `classId` with each group's
   * entry replaced by the latest row for that group.
   *
   * ⚠️ PER GROUP. Replacing the list wholesale would unenrol her from every other subject
   * as a side effect of being moved in one.
   */
  async currentClassIds(studentDoc: any): Promise<string[]> {
    const raw = studentDoc ? this.getField(studentDoc, 'classId') : '';
    const base: string[] = Array.isArray(raw) ? raw.filter(x => x) : (raw ? [String(raw)] : []);
    const index = await this.ensurePlacementIndex();
    if (!index.size) { return base; }            // no rows: exactly the old answer
    const studentId = studentDoc && studentDoc._id;
    const moved: any[] = [];
    index.forEach((row, key) => { if (key.indexOf(`${studentId}::`) === 0) { moved.push(row); } });
    if (!moved.length) { return base; }

    const groups = await this.groupLookup(base.concat(moved.map(r => r.fromClassId)));
    const sets = await this.setLookup(
      Array.from(groups.values()).concat(moved.map(r => r.groupNodeId)));
    return foldEnrolments({
      base,
      moved,
      groupOf: (classId: string) => groups.get(classId) || '',
      setOf: (groupNodeId: string) => sets.get(groupNodeId) || null
    });
  }

  /**
   * `classId` -> group node id, for a batch of class ids, resolved ONCE.
   *
   * The fold is synchronous by contract, so every lookup it needs is materialised before it runs.
   * That is also the fix for the cost: the previous shape `await`ed a class document per row per
   * class, and a boot pass folds every class of every group — fourteen of them in SEF.
   */
  private async groupLookup(classIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const id of classIds) {
      if (!id || out.has(id)) { continue; }
      out.set(id, await this.groupNodeIdOf(id));
    }
    return out;
  }

  /** `groupNodeId` -> its declared exclusive set, or null. Resolved once, same reason as above. */
  private async setLookup(groupNodeIds: string[]): Promise<Map<string, DeclaredSet | null>> {
    const out = new Map<string, DeclaredSet | null>();
    for (const id of groupNodeIds) {
      if (!id || out.has(id)) { continue; }
      out.set(id, await this.dashboard.exclusiveSetOf(id));
    }
    return out;
  }

  /** `fromClassId` -> its group, for every row in the index. Resolved once per fold. */
  private async originGroups(index: Map<string, any>): Promise<Map<string, string>> {
    const ids = new Set<string>();
    index.forEach((row: any) => { if (row.fromClassId) { ids.add(row.fromClassId); } });
    const out = new Map<string, string>();
    for (const id of ids) { out.set(id, await this.groupNodeIdOf(id)); }
    return out;
  }

  private async groupNodeIdOf(classId: string): Promise<string> {
    if (!classId) { return ''; }
    try {
      const doc: any = await this.getClassDoc(classId);
      return (doc && doc.groupNodeId) || '';
    } catch (e) { return ''; }
  }

  /**
   * Record that a teacher read a feedback message, and for how long.
   *
   * Kept as its own method because the group JS already calls it, but it is now just a
   * usage row of type `activity-view` — reading a lesson IS app usage, and having it in
   * a second doc type meant two reads and two CSVs to answer one question.
   */
  async logFeedbackView(view: {
    feedbackId?: string, tag?: string, tagLabel?: string,
    curriculumId?: string, itemId?: string, percentile?: any,
    title?: string, formId?: string,
    studentId?: string, classId?: string,
    openedAt: number, closedAt: number
  }): Promise<void> {
    await this.logUsage({
      type: 'activity-view',
      startedAt: view.openedAt || Date.now(),
      endedAt: view.closedAt || Date.now(),
      curriculumId: view.curriculumId, classId: view.classId,
      feedbackId: view.feedbackId, tag: view.tag, tagLabel: view.tagLabel,
      title: view.title, formId: view.formId, formItem: view.itemId,
      percentile: view.percentile,
    });
  }

  /** Read flat `activity-log` rows, each as a plain {name:value} object, newest first.
   *  LEGACY READ ONLY: nothing writes `activity-log` any more — feedback reads are
   *  `usage-log` rows of type `activity-view`. Kept so rows written before that change
   *  stay readable; use `getUsageLog({type:'activity-view'})` for new work. */
  async getActivityLog(opts: { studentId?: string } = {}): Promise<any[]> {
    let db: any;
    try { db = await this.dashboard.getUserDB(); } catch (e) { return []; }
    let rows: any[] = [];
    try {
      const res = await db.query('tangy-class/responsesByFormId', { key: 'activity-log', include_docs: true });
      rows = (res.rows || []).map((r: any) => r.doc);
    } catch (e) { return []; }
    const flat = rows
      .filter((d: any) => d && !isArchived(d) && (!opts.studentId || d.studentId === opts.studentId))
      .map((d: any) => {
        const o: any = { _id: d._id, timestamp: d.timestamp };
        ((d.items && d.items[0] && d.items[0].inputs) || []).forEach((inp: any) => { o[inp.name] = inp.value; });
        return o;
      });
    flat.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return flat;
  }

  /** Read flat `student-log` rows (optionally for one student), each as a plain
   *  {name:value} object plus the raw metadata, newest first. */
  async getEvalLog(opts: { studentId?: string } = {}): Promise<any[]> {
    let db: any;
    try { db = await this.dashboard.getUserDB(); } catch (e) { return []; }
    let rows: any[] = [];
    try {
      const res = await db.query('tangy-class/responsesByFormId', { key: 'student-log', include_docs: true });
      rows = (res.rows || []).map((r: any) => r.doc);
    } catch (e) { return []; }
    const flat = rows
      .filter((d: any) => d && !isArchived(d) && (!opts.studentId || d.studentId === opts.studentId))
      .map((d: any) => {
        const o: any = { _id: d._id, timestamp: d.timestamp };
        ((d.items && d.items[0] && d.items[0].inputs) || []).forEach((inp: any) => { o[inp.name] = inp.value; });
        return o;
      });
    flat.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return flat;
  }

  /** studentId -> the timestamp of their most recent assessment, read from the eval
   *  log rather than from the response docs (P3). The log already carries every
   *  assessment's timestamp in the same fields a response doc uses, and one flat read
   *  beats walking each class's responses; scope it to a group with `curriculumId`.
   *  Empty when the group has not enabled the eval log. */
  async getLastAssessmentTimestamps(opts: { curriculumId?: string } = {}): Promise<{ [studentId: string]: number }> {
    const rows = await this.getEvalLog();
    const out: { [studentId: string]: number } = {};
    for (const r of rows) {                                    // newest first
      if (!r.studentId) { continue; }
      if (opts.curriculumId && r.curriculumId !== opts.curriculumId) { continue; }
      const ts = Number(r.timestamp) || Date.parse(r.timestamp) || 0;
      if (!out[r.studentId] || ts > out[r.studentId]) { out[r.studentId] = ts; }
    }
    return out;
  }

  /** Per-subject count of the students CURRENTLY in each subject across a grade —
   *  a student's current subject is the curriculum of their most recent log row.
   *  Returns { curriculumId: count }. Requires the eval log (evalLog flag). */
  async countCurrentSubjects(gradeId?: string): Promise<{ [curriculumId: string]: number }> {
    const log = await this.getEvalLog();
    // Newest first already; the first row seen per student is their latest subject.
    const latestByStudent: { [sid: string]: string } = {};
    const gradeById: { [sid: string]: string } = {};
    for (const row of log) {
      if (!row.studentId) { continue; }
      if (latestByStudent[row.studentId] === undefined) {
        latestByStudent[row.studentId] = row.curriculumId || '';
        gradeById[row.studentId] = row.gradeId || '';
      }
    }
    const counts: { [curriculumId: string]: number } = {};
    for (const sid of Object.keys(latestByStudent)) {
      if (gradeId && gradeById[sid] !== gradeId) { continue; }
      const cur = latestByStudent[sid];
      if (!cur) { continue; }
      counts[cur] = (counts[cur] || 0) + 1;
    }
    return counts;
  }

  // ── lesson progress (Shughuli) ───────────────────────────────────────────────
  // Which lesson a GROUP is on, not a student: the whole group works from the same
  // script, so progress belongs to the (class, curriculum) pair. Its own doc type,
  // sharing nothing with attendance — no attendance fields, no attendance docs — only
  // the same well-proven save idiom (fixed per-class _id, refresh _rev, then save).

  private lessonProgressId(classId: string, curriculumId: string): string {
    return `lesson-progress-${classId}-${curriculumId}`;
  }

  /** A group's lesson progress. Returns a fresh, unsaved doc when none exists yet, so
   *  a caller never has to distinguish "new group" from "no data". */
  async getLessonProgress(classId: string, curriculumId: string): Promise<any> {
    const _id = this.lessonProgressId(classId, curriculumId);
    try {
      const doc: any = await this.dashboard.getDoc(_id);
      if (doc) {
        doc.completed = doc.completed || {};
        return doc;
      }
    } catch (e) { /* none yet */ }
    return {
      _id, collection: 'TangyFormResponse', type: 'lesson-progress',
      form: { id: 'lesson-progress', title: 'Lesson Progress' },
      classId, curriculumId,
      currentLessonId: '',
      completed: {},          // lessonId -> { timestamp }
      timestamp: Date.now(),
    };
  }

  /** Persist a group's lesson progress (handles _rev like the other registers). */
  async saveLessonProgress(doc: any): Promise<any> {
    if (!doc || !doc._id) { throw new Error('saveLessonProgress: doc._id is required'); }
    doc.completed = doc.completed || {};
    doc.timestamp = Date.now();
    try { const cur: any = await this.dashboard.getDoc(doc._id); if (cur && cur._rev) { doc._rev = cur._rev; } } catch (e) { /* new */ }
    await this.dashboard.saveDoc(doc);
    return doc;
  }

  /** Mark one lesson done and point the group at the next one, in a single write. */
  async completeLesson(classId: string, curriculumId: string, lessonId: string, nextLessonId = ''): Promise<any> {
    const doc = await this.getLessonProgress(classId, curriculumId);
    doc.completed[lessonId] = { timestamp: Date.now() };
    doc.currentLessonId = nextLessonId || '';
    return this.saveLessonProgress(doc);
  }

  // ── lifecycle ────────────────────────────────────────────────────────────────

  /** Called once by app.component after T + DB + login are ready. */
  async announceReady(): Promise<void> {
    await this.emitContext();
    try {
      document.documentElement.dispatchEvent(
        new CustomEvent('teach:ready', { detail: { version: this.version } })
      );
    } catch (e) { /* non-DOM env */ }
    // The curriculum list may have been replaced by a content update since the last time this
    // index was built, and it decides where children are placed. Cheap: it is rebuilt lazily.
    this.invalidateGroupAnnotations();
    // Opt-in evaluation log (no-op unless the group set teachProperties.evalLog).
    this.startEvalLog().catch(() => {});
  }
}
