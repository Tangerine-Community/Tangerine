// Curriculum roster — the dashboard replica: each student with status badge,
// progress bar, subtask completion dots, and x/y counter. Tapping opens the eval modal.
import { S } from './state.js';
import { el, icon, spinner, emptyState } from './dom.js';
import { teach } from './api.js';
import { openEvalModal } from './eval-modal.js';

export function progressOf(student, formList) {
  let total = formList.length, completed = 0;
  formList.forEach(f => { if (student.forms[f.id] && student.forms[f.id].response) completed++; });
  return { completed, total, percentage: total ? (completed / total) * 100 : 0 };
}

export function dotClass(student, formId, primary, secondary) {
  const r = student.forms[formId] && student.forms[formId].response;
  if (!r) return 'ch-dot--grey';
  const s = r.scorePercentageCorrect;
  if (s >= primary) return 'ch-dot--great';
  if (s >= secondary) return 'ch-dot--good';
  return 'ch-dot--concerning';
}

export function badgeOf(p) {
  if (p.completed === 0) return { label: 'Not Started', cls: 'not-started' };
  if (p.completed === p.total) return { label: 'Complete', cls: 'complete' };
  return { label: 'In Progress', cls: 'in-progress' };
}

export async function renderRoster(container) {
  const list = el('div', 'cm-list');
  container.appendChild(list);
  list.appendChild(spinner('Loading students…'));

  if (!S.roster) {
    try { S.roster = await teach().getRoster(S.classId, S.curriculumId); }
    catch (e) { S.roster = { formList: [], students: [], scoringPrimaryThreshold: 70, scoringSecondaryThreshold: 60 }; }
  }
  const roster = S.roster;
  list.innerHTML = '';

  if (!roster.students.length) {
    return list.appendChild(emptyState('face', 'No students registered.', 'Add Student', () => teach().openStudentRegistration(S.classId)));
  }

  roster.students.forEach(student => {
    const p = progressOf(student, roster.formList);
    const badge = badgeOf(p);
    const c = el('div', 'cm-card cm-card--student');
    const ic = el('span', 'cm-card__icon cm-card__icon--student'); ic.appendChild(icon('person')); c.appendChild(ic);

    const body = el('span', 'cm-card__body');
    const headRow = el('div', 'ch-card-header-row');
    headRow.appendChild(el('span', 'cm-card__title',
      ((student.student_name || '') + ' ' + (student.student_surname || '')).trim() || '(student)'));
    headRow.appendChild(el('span', 'ch-status-badge ch-status-badge--' + badge.cls, badge.label));
    body.appendChild(headRow);

    const prog = el('div', 'ch-curriculum-progress');
    const bar = el('div', 'ch-curriculum-bar'); const fill = el('div', 'ch-curriculum-fill');
    fill.style.width = p.percentage + '%'; bar.appendChild(fill); prog.appendChild(bar);
    prog.appendChild(el('span', 'ch-curriculum-text', '(' + p.completed + '/' + p.total + ')'));
    body.appendChild(prog);

    const hist = el('div', 'ch-dashboard-history-container');
    const dots = el('div', 'ch-dashboard-history-bar');
    roster.formList.forEach(f => {
      const dot = el('div', 'ch-dashboard-dot ' + dotClass(student, f.id, roster.scoringPrimaryThreshold, roster.scoringSecondaryThreshold));
      const r = student.forms[f.id] && student.forms[f.id].response;
      dot.title = f.title + (r ? ': ' + r.scorePercentageCorrect + '%' : ' (Not Started)');
      dots.appendChild(dot);
    });
    hist.appendChild(dots);
    hist.appendChild(el('span', 'ch-dashboard-history-text', p.completed + ' of ' + p.total + ' subtasks completed'));
    body.appendChild(hist);

    c.appendChild(body);
    c.appendChild(el('i', 'material-icons cm-card__chevron', 'chevron_right'));
    c.addEventListener('click', () => openEvalModal(student));
    list.appendChild(c);
  });
}
