// Behavior — recoded from BehaviorCheck. Lists students with their behavior
// status; tapping opens the behavior scoring form (facade owns the register).
import { S } from './state.js';
import { el, icon, spinner, emptyState } from './dom.js';
import { teach } from './api.js';

function behaviorPct(student) {
  return student.behavior && student.behavior.internalPercentage;
}
function behaviorClass(pct, primary, secondary) {
  if (pct == null) return 'beh--none';
  if (pct >= primary) return 'beh--great';
  if (pct >= secondary) return 'beh--good';
  return 'beh--mediocre';
}

export async function renderBehavior(container) {
  const list = el('div', 'cm-list');
  container.appendChild(list);
  list.appendChild(spinner('Loading behavior…'));

  let b;
  try { b = await teach().getBehavior(S.classId, S.curriculumId); }
  catch (e) { list.innerHTML = ''; list.appendChild(el('div', 'cm-empty', 'Could not load behavior.')); return; }
  S.behavior = b;
  list.innerHTML = '';

  if (!b.list.length) {
    return list.appendChild(emptyState('face', 'No students registered.', 'Add Student', () => teach().openStudentRegistration(S.classId)));
  }

  b.list.forEach(student => {
    const pct = behaviorPct(student);
    const c = el('div', 'cm-card cm-card--student');
    const ic = el('span', 'cm-card__icon cm-card__icon--student'); ic.appendChild(icon('person')); c.appendChild(ic);
    const body = el('span', 'cm-card__body');
    body.appendChild(el('span', 'cm-card__title',
      ((student.student_name || '') + ' ' + (student.student_surname || '')).trim() || '(student)'));
    body.appendChild(el('span', 'cm-card__meta', pct != null ? ('Behavior: ' + pct + '%') : 'Not scored yet'));
    // 30-day history strip + overall behavior %
    const h = (b.history || {})[student.id];
    if (h) {
      const hist = el('div', 'hist-row');
      const strip = el('div', 'hist-bar');
      h.statusList.forEach(st => strip.appendChild(el('span', 'hist-dot hist-dot--' + st)));
      hist.appendChild(strip);
      hist.appendChild(el('span', 'hist-pct hist-pct--' + behaviorClass(h.overallPercentage, b.primaryThreshold, b.secondaryThreshold).replace('beh--', ''), h.overallPercentage + '%'));
      body.appendChild(hist);
    }
    c.appendChild(body);

    const pill = el('span', 'beh-pill ' + behaviorClass(pct, b.primaryThreshold, b.secondaryThreshold), pct != null ? pct + '%' : '—');
    c.appendChild(pill);
    c.appendChild(el('i', 'material-icons cm-card__chevron', 'chevron_right'));
    c.addEventListener('click', () => {
      teach().openBehaviorForm({
        classId: S.classId, studentId: student.id,
        curriculumLabel: b.curriculumLabel, reportDate: b.reportDate,
        responseId: student.behavior && student.behavior.formResponseId
      });
    });
    list.appendChild(c);
  });
}
