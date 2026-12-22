// Attendance — recoded from AttendanceCheck. Per-student present/absent (or the form's statuses)
// toggle that auto-saves the register through the facade.
import { S } from './state.js';
import { el, icon, btn, spinner, emptyState, root } from './dom.js';
import { teach } from './api.js';
import { render } from './app.js';

// Statuses come from the attendance form's `status` input (1/2/3 or present/absent/left_early), read by
// `teach().attendanceRules`; without one the register is Present / Absent (docs/developer/teach-data-dictionary.md).
// This example cycles the options and asks no follow-up questions; attendance-follow-up.js shows how.
function rules() { return teach().attendanceRules || null; }

function statusOf(student, cfg) {
  if (cfg && rules()) return rules().statusOfRow(student, cfg);
  return student.absent === true ? 'absent' : 'present';
}
function roleOf(value) {
  return (rules() && rules().statusRole(value)) || (value === 'present' ? 'present' : 'absent');
}
function labelOf(value, cfg) {
  const o = cfg && cfg.options.find(x => x.value === value);
  return o ? (o.label || o.value) : LABEL[value];
}
const LABEL = { present: 'Present', absent: 'Absent' };

function pctClass(pct, primary, secondary) {
  if (pct == null) return 'none';
  if (pct >= (primary != null ? primary : 70)) return 'great';
  if (pct >= (secondary != null ? secondary : 50)) return 'good';
  return 'mediocre';
}

// A tap moves to the next status. With a status input, core's rule writes the row
// (status + absent); without one, Present <-> Absent.
function cycle(student, cfg) {
  const cur = statusOf(student, cfg);
  if (cfg && rules()) {
    const values = cfg.options.map(o => o.value);
    const next = values[(values.indexOf(cur) + 1) % values.length];
    // Swap the row's content in place: answers applyStatus dropped must go too.
    const row = rules().applyStatus(student, next, {}, cfg);
    Object.keys(student).forEach(k => { if (!(k in row)) delete student[k]; });
    Object.assign(student, row);
    return;
  }
  student.absent = cur === 'present';
  delete student.late;
}

export async function renderAttendance(container) {
  const list = el('div', 'cm-list');
  container.appendChild(list);
  list.appendChild(spinner('Loading attendance…'));

  let a;
  try { a = await teach().getAttendance(S.classId, S.curriculumId, S.attendanceDate || undefined); }
  catch (e) { list.innerHTML = ''; list.appendChild(el('div', 'cm-empty', 'Could not load attendance.')); return; }
  S.attendance = a;
  list.innerHTML = '';

  if (!a.list.length) {
    return list.appendChild(emptyState('face', 'No students registered.', 'Add Student', () => teach().openStudentRegistration(S.classId)));
  }

  // Per-student history containers, so we can refresh the 30-day strip + % in
  // place after each save without rebuilding the whole list.
  const histEls = {};
  function fillHistory(student) {
    const holder = histEls[student.id];
    if (!holder) return;
    holder.innerHTML = '';
    const h = (a.history || {})[student.id];
    if (!h) return;
    const strip = el('div', 'hist-bar');
    h.statusList.forEach(st => strip.appendChild(el('span', 'hist-dot hist-dot--' + st)));
    holder.appendChild(strip);
    holder.appendChild(el('span', 'hist-pct hist-pct--' + pctClass(h.overallPercentage, a.primaryThreshold, a.secondaryThreshold), h.overallPercentage + '%'));
  }
  // Re-fetch the freshly-recomputed history after a save and repaint the strips.
  async function refreshHistory() {
    try {
      const fresh = await teach().getAttendance(S.classId, S.curriculumId, S.attendanceDate || undefined);
      a.history = fresh.history || {};
    } catch (e) {}
    a.list.forEach(fillHistory);
  }

  a.list.forEach(student => {
    const c = el('div', 'cm-card cm-card--student');
    const ic = el('span', 'cm-card__icon cm-card__icon--student'); ic.appendChild(icon('person')); c.appendChild(ic);
    const body = el('span', 'cm-card__body');
    body.appendChild(el('span', 'cm-card__title',
      ((student.student_name || '') + ' ' + (student.student_surname || '')).trim() || '(student)'));
    // 30-day history strip + overall attendance % (refreshed in place on save)
    const hist = el('div', 'hist-row');
    histEls[student.id] = hist;
    body.appendChild(hist);
    fillHistory(student);
    c.appendChild(body);

    const cfg = a.statusConfig || null;
    const paint = () => {
      const cur = statusOf(student, cfg);
      pill.className = 'att-pill att-pill--' + roleOf(cur);
      pill.textContent = labelOf(cur, cfg);
    };
    const pill = el('button', 'att-pill');
    paint();
    pill.addEventListener('click', async () => {
      cycle(student, cfg);
      paint();
      // Ensure a register exists, then save the whole list.
      if (!a.register) { a.register = teach().buildAttendanceRegister(a.pending, a.list, ''); }
      a.register.attendanceList = a.list;
      try { await teach().saveAttendance(a.register); } catch (e) {}
      await refreshHistory();
    });
    c.appendChild(pill);
    list.appendChild(c);
  });

  // No record yet for this date → a blocking popup (mirrors AttendanceCheck's
  // "Begin Attendance Record?" dialog). Begin creates + saves the register;
  // Cancel returns to Curriculum WITHOUT showing/creating attendance for the day.
  if (!a.register) { showBeginModal(a); }
}

function showBeginModal(a) {
  const existing = document.querySelector('#att-begin-layer');
  if (existing) existing.remove();

  const layer = el('div', 'ch-dialog-overlay'); layer.id = 'att-begin-layer';
  const dlg = el('div', 'ch-dialog');
  dlg.appendChild(el('h3', 'ch-dialog-title', 'Begin Attendance Record?'));
  dlg.appendChild(el('p', 'ch-dialog-subtitle', 'Would you like to start the class attendance record for the selected date?'));

  const dateRow = el('div', 'att-begin-date');
  dateRow.appendChild(icon('calendar_today'));
  dateRow.appendChild(el('span', null, a.reportDate));
  dlg.appendChild(dateRow);

  const actions = el('div', 'ch-dialog-actions');
  actions.appendChild(btn('ch-dialog-cancel-btn', [document.createTextNode('Cancel')], () => {
    layer.remove();
    // Reset the chosen date back to today so returning to Attendance doesn't
    // immediately re-open this popup for the same (record-less) date.
    S.attendanceDate = '';
    S.attendance = null;
    S.activeTab = 'curriculum';
    render();
  }));
  actions.appendChild(btn('att-begin__btn', [document.createTextNode('Begin')], async () => {
    a.register = teach().buildAttendanceRegister(a.pending, a.list, '');
    try { await teach().saveAttendance(a.register); } catch (e) {}
    layer.remove();
    S.attendance = null;
    render();
  }));
  dlg.appendChild(actions);

  layer.appendChild(dlg);
  root().appendChild(layer);
}
