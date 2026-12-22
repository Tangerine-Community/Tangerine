// Selection wizard: Grade → Class/group → Subject. Drives the facade context
// (setCurrentGrade/Class/Subject) and, once a subject is chosen, enters view mode.
import { S } from './state.js';
import { el, icon, btn, card, emptyState } from './dom.js';
import { teach } from './api.js';
import { render } from './app.js';

export async function onSelectGrade(g) {
  S.gradeId = g.id; S.gradeLabel = g.label;
  teach().setCurrentGrade(g.id);
  S.classesInGrade = await teach().listClasses(g.id);
  if (S.classesInGrade.length === 1) { return onSelectClass(S.classesInGrade[0]); }
  S.step = 'class'; render();
}

export async function onSelectClass(c) {
  S.classId = c.id; S.classLabel = c.label;
  await teach().setCurrentClass(c.id);
  S.subjects = await teach().listSubjects(c.id);
  if (!S.subjects.length) { S.curriculumId = ''; S.curriculumLabel = ''; return enterView(); }
  S.step = 'subject'; render();
}

export async function onSelectSubject(s) {
  S.curriculumId = s.id; S.curriculumLabel = s.label;
  await teach().setCurrentSubject(s.id);
  await setFirstSubtask();
  enterView();
}

// Mirror class-header.populateSubtasks: default the current subtask to the first
// one of the subject. This populates class-currentItemId so the bottom-nav
// Reports menu can offer the (subtask-scoped) Class grouping report.
export async function setFirstSubtask() {
  try {
    const subs = await teach().listSubtasks(S.classId, S.curriculumId);
    await teach().setCurrentSubtask(subs && subs.length ? subs[0].id : '');
  } catch (e) { /* leave as-is */ }
}

export function enterView() {
  S.mode = 'view'; S.activeTab = 'curriculum';
  S.roster = null; S.attendance = null; S.behavior = null; S.scores = null; S.dashboard = null;
  render();
}

// Drop straight into a class's context (used after Add Class). Sets the grade +
// class selection, then lands on the subject picker — or the view if the class
// has 0/1 subjects — i.e. the class's own landing page, never the grade wizard.
export async function enterClassContext(row) {
  S.gradeId = teach().getGradeId(row.doc);
  const g = S.grades.find(x => x.id === S.gradeId);
  S.gradeLabel = g ? g.label : '';
  if (S.gradeId) {
    teach().setCurrentGrade(S.gradeId);
    S.classesInGrade = await teach().listClasses(S.gradeId);
  }
  await onSelectClass(row);
}

// Back / breadcrumb navigation into a wizard step, keeping current selections.
export async function goToStep(step) {
  S.mode = 'wizard'; S.step = step;
  if (step === 'class' && S.gradeId) { S.classesInGrade = await teach().listClasses(S.gradeId); }
  if (step === 'subject' && S.classId) { S.subjects = await teach().listSubjects(S.classId); }
  render();
}

export function renderWizard(container) {
  const head = el('div', 'ch-wizard-head');
  if (S.step !== 'grade') {
    head.appendChild(btn('ch-back', [icon('arrow_back')], () => goToStep(S.step === 'subject' ? 'class' : 'grade')));
  }
  head.appendChild(el('span', 'ch-step-title',
    S.step === 'grade' ? 'Grade' : S.step === 'class' ? 'Class / group' : 'Subject'));
  if (S.step === 'class') head.appendChild(el('span', 'ch-step-context', S.gradeLabel));
  if (S.step === 'subject') head.appendChild(el('span', 'ch-step-context', S.classLabel));
  container.appendChild(head);

  const list = el('div', 'cm-list');
  container.appendChild(list);

  if (S.step === 'grade') {
    if (!S.grades.length) {
      return list.appendChild(emptyState('class', 'No classes registered yet.', 'Add Class', () => teach().openClassRegistration()));
    }
    S.grades.forEach(g => list.appendChild(card(icon('school'), g.label, () => onSelectGrade(g))));
  } else if (S.step === 'class') {
    S.classesInGrade.forEach(c => list.appendChild(card(icon('groups'), c.label, () => onSelectClass(c))));
  } else {
    S.subjects.forEach(s => list.appendChild(card(icon('menu_book'), s.label, () => onSelectSubject(s))));
  }
}
