// Eval modal: the subtask picker shown when a student is tapped. Mirrors the
// core dashboard dialog; selecting a subtask opens its assessment form.
import { S } from './state.js';
import { el, icon, btn, root } from './dom.js';
import { teach } from './api.js';

// A score wears its band from the score scale, concerning -> great, the same band the
// reports give it. Nothing when the percentile cannot be read: the pill stays neutral.
const BANDS = ['concerning', 'poor', 'mediocre', 'good', 'great'];
function bandClass(score) {
  let p = null;
  try { p = teach().calculatePercentile(score); } catch (e) { p = null; }
  return BANDS[p] ? ' ch-score-value--' + BANDS[p] : '';
}

export function openEvalModal(student) { S.dialogStudent = student; renderModal(); }
export function closeEvalModal() { S.dialogStudent = null; renderModal(); }

export function renderModal() {
  const existing = document.querySelector('#teach-modal-layer');
  if (existing) existing.remove();
  if (!S.dialogStudent || !S.roster) return;
  const student = S.dialogStudent;

  const layer = el('div', 'ch-dialog-overlay'); layer.id = 'teach-modal-layer';
  const dlg = el('div', 'ch-dialog ch-subtask-dialog');
  dlg.appendChild(el('h3', 'ch-dialog-title', 'Select Subtask - ' + (student.student_name || '')));
  dlg.appendChild(el('p', 'ch-dialog-subtitle', 'Select a subtask/section to assess or edit:'));

  const slist = el('div', 'ch-dialog-subtask-list');
  S.roster.formList.forEach(item => {
    const done = !!(student.forms[item.id] && student.forms[item.id].response);
    const row = el('div', 'ch-dialog-subtask-item' + (done ? ' ch-dialog-subtask-item--completed' : ''));
    const main = el('div', 'ch-subtask-item-main');
    main.appendChild(el('span', 'ch-subtask-item-title', item.title));
    main.appendChild(el('span', 'ch-subtask-item-status' + (done ? '' : ' ch-status--pending'), done ? 'Completed' : 'Not Started'));
    row.appendChild(main);
    if (done) {
      const sc = el('div', 'ch-subtask-item-score');
      const pct = student.forms[item.id].response.scorePercentageCorrect || 0;
      sc.appendChild(el('span', 'ch-score-value' + bandClass(pct), pct + '%'));
      row.appendChild(sc);
    }
    row.appendChild(el('i', 'material-icons ch-subtask-chevron', 'chevron_right'));
    row.addEventListener('click', async () => {
      let responseId = null;
      try { responseId = await teach().getStudentResponseId(S.classId, S.curriculumId, student.id); } catch (e) {}
      teach().openAssessment({ classId: S.classId, curriculumId: S.curriculumId, studentId: student.id, subtaskId: item.id, responseId });
    });
    slist.appendChild(row);
  });
  dlg.appendChild(slist);

  const actions = el('div', 'ch-dialog-actions');
  actions.appendChild(btn('ch-dialog-cancel-btn', [document.createTextNode('Cancel')], closeEvalModal));
  dlg.appendChild(actions);

  layer.appendChild(dlg);
  layer.addEventListener('click', ev => { if (ev.target === layer) closeEvalModal(); });
  root().appendChild(layer);
}
