// App orchestration: render dispatch + boot (restore prior selection or start
// the wizard). Pages import render() from here to re-render after state changes.
import { S } from './state.js';
import { root } from './dom.js';
import { teach } from './api.js';
import { renderWizard, enterClassContext, setFirstSubtask } from './wizard.js';
import { renderActionBar } from './action-bar.js';
import { renderRoster } from './roster.js';
import { renderModal } from './eval-modal.js';
import { renderAttendance } from './attendance.js';
import { renderBehavior } from './behavior.js';
import { renderScores } from './scores.js';
import { renderDashboard } from './dashboard.js';
import { renderReports } from './reports.js';

export async function render() {
  const container = root();
  if (!container || !teach()) return;
  container.__teachRendered = true;
  container.innerHTML = '';
  if (S.mode === 'wizard') {
    renderWizard(container);
  } else {
    renderActionBar(container);
    if (S.activeTab === 'attendance') {
      await renderAttendance(container);
    } else if (S.activeTab === 'behavior') {
      await renderBehavior(container);
    } else if (S.activeTab === 'scores') {
      await renderScores(container);
    } else if (S.activeTab === 'dashboard') {
      await renderDashboard(container);
    } else if (S.activeTab === 'reports') {
      await renderReports(container);
    } else {
      await renderRoster(container);
      renderModal();
    }
  }
}

// Restore a prior selection (context owned by the facade), else start the wizard.
export async function boot() {
  // Returning from a core form re-runs boot() but the module-level S survives: drop stale cached
  // data, close a leftover eval modal and bust the facade's caches.
  S.dialogStudent = null;
  S.roster = null; S.attendance = null; S.behavior = null; S.scores = null; S.dashboard = null;
  S.reportGrouping = null; S.reportTask = null; S.reportSubtest = null; S.reportSubtestFor = ''; S.reportStudents = null;
  try { teach().refresh(); } catch (e) {}

  S.useAttendanceFeature = false;
  S.useBehaviorFeature = false;
  S.useScoresFeature = false;
  S.showAttendanceDashboard = false;
  try {
    const cfg = await teach().getTeachConfig();
    // Behavior/Scores fall back to the attendance flag when unset (the facade
    // already applies that), so existing groups keep all three until they opt
    // out of one. The dashboard shows if ANY feature is on.
    S.useAttendanceFeature = cfg.useAttendanceFeature;
    S.useBehaviorFeature = cfg.useBehaviorFeature;
    S.useScoresFeature = cfg.useScoresFeature;
    S.showAttendanceDashboard = cfg.useAttendanceFeature || cfg.useBehaviorFeature || cfg.useScoresFeature;
    S.editableAttendanceDate = cfg.editableAttendanceDate;
  } catch (e) {}
  try { S.grades = await teach().listGrades(); } catch (e) { S.grades = []; }

  // Just came back from Add Class → land in the newly created class's context.
  if (S.knownClassIds) {
    const prev = S.knownClassIds; S.knownClassIds = null;
    try {
      const classes = await teach().listClasses();
      const added = classes.find(c => prev.indexOf(c.id) === -1);
      if (added) { await enterClassContext(added); return; }
    } catch (e) {}
  }

  let ctx = { classId: '', curriculumId: '' };
  try { ctx = await teach().getContext(); } catch (e) {}
  if (ctx.classId && ctx.curriculumId) {
    try {
      const classes = await teach().listClasses();
      const cRow = classes.find(c => c.id === ctx.classId);
      if (cRow) {
        S.classId = cRow.id; S.classLabel = cRow.label;
        S.gradeId = teach().getGradeId(cRow.doc);
        const g = S.grades.find(x => x.id === S.gradeId);
        S.gradeLabel = g ? g.label : '';
        S.subjects = await teach().listSubjects(S.classId);
        const sRow = S.subjects.find(s => s.id === ctx.curriculumId);
        if (sRow) {
          S.curriculumId = sRow.id; S.curriculumLabel = sRow.label; S.mode = 'view';
          await setFirstSubtask();
        }
      }
    } catch (e) {}
  }
  render();
}
