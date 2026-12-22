// Scores — a faithful duplicate of AttendanceScoresComponent (NOT a redesign):
// unit tabs, then a Student | Score table with a 0-100 number input per student.
// Edits auto-save the scores register through the facade.
import { S } from './state.js';
import { el, icon, spinner, emptyState } from './dom.js';
import { teach } from './api.js';

let activeUnit = 0;

export async function renderScores(container) {
  const wrap = el('div', 'sc-wrap');
  container.appendChild(wrap);
  wrap.appendChild(spinner('Loading scores…'));

  if (!S.scores) {
    try { S.scores = await teach().getScores(S.classId, S.curriculumId); }
    catch (e) { wrap.innerHTML = ''; wrap.appendChild(el('div', 'cm-empty', 'Could not load scores.')); return; }
  }
  const model = S.scores;
  wrap.innerHTML = '';

  const hint = el('div', 'sc-hint');
  hint.appendChild(icon('info_outline'));
  hint.appendChild(el('span', null, 'Select a unit tab then enter scores for each student'));
  wrap.appendChild(hint);

  if (!model.list.length) {
    return wrap.appendChild(emptyState('people_outline', 'No Students currently registered.', 'Add Student', () => teach().openStudentRegistration(S.classId)));
  }

  const units = (model.units && model.units.length) ? model.units : ['Score'];
  if (activeUnit >= units.length) activeUnit = 0;

  const tabs = el('div', 'sc-tabs');
  units.forEach((u, i) => {
    const t = el('button', 'sc-tab' + (i === activeUnit ? ' sc-tab--active' : ''), u);
    t.addEventListener('click', () => { activeUnit = i; renderTable(); });
    tabs.appendChild(t);
  });
  wrap.appendChild(tabs);

  const tableHost = el('div', 'sc-table-host');
  wrap.appendChild(tableHost);

  function renderTable() {
    Array.from(tabs.children).forEach((t, i) => { t.className = 'sc-tab' + (i === activeUnit ? ' sc-tab--active' : ''); });
    tableHost.innerHTML = '';
    const table = el('table', 'sc-table');
    const thead = el('thead');
    const hr = el('tr');
    hr.appendChild(el('th', 'sc-th-student', 'Student'));
    hr.appendChild(el('th', 'sc-th-score', 'Score'));
    thead.appendChild(hr); table.appendChild(thead);

    const tbody = el('tbody');
    const key = 'score_' + activeUnit;
    model.list.forEach(student => {
      const tr = el('tr');

      const tdName = el('td', 'sc-td-student');
      const info = el('div', 'sc-student-info');
      const av = el('span', 'sc-student-avatar'); av.appendChild(icon('person')); info.appendChild(av);
      info.appendChild(el('span', 'sc-student-name',
        ((student.student_name || '') + ' ' + (student.student_surname || '')).trim() || '(student)'));
      tdName.appendChild(info);
      tdName.addEventListener('click', () => teach().openStudentRecord(S.classId, student.id));
      tr.appendChild(tdName);

      const tdScore = el('td', 'sc-td-score');
      const input = el('input', 'sc-input');
      input.type = 'number'; input.min = '0'; input.max = '100';
      if (student[key] != null) input.value = student[key];
      input.addEventListener('change', async () => {
        let v = parseFloat(input.value);
        if (input.value === '' || isNaN(v)) { student[key] = undefined; }
        else if (v < 0 || v > 100) { alert('Score must be between 0 and 100'); input.value = ''; student[key] = 0; }
        else { student[key] = v; }
        model.register.scoreList = model.list;
        try { await teach().saveScores(model.register); } catch (e) {}
      });
      tdScore.appendChild(input);
      tr.appendChild(tdScore);

      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableHost.appendChild(table);
  }
  renderTable();
}
