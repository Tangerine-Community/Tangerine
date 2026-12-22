// Attendance Dashboard — a faithful duplicate of AttendanceDashboardComponent
// (NOT a redesign): per-student summary cards with attendance / behavior / score
// badges coloured against the configured thresholds. Read-only aggregate view.
import { S } from './state.js';
import { el, icon, spinner } from './dom.js';
import { teach } from './api.js';

function badgeClass(pct, primary, secondary) {
  if (pct == null) return '';
  if (pct >= primary) return 'ch-badge--great';
  if (pct >= secondary) return 'ch-badge--good';
  return 'ch-badge--mediocre';
}

function pctBadge(iconName, pct, cls) {
  const b = el('span', 'ch-badge ' + (cls || ''));
  b.appendChild(icon(iconName));
  b.appendChild(el('span', null, ' ' + (pct != null ? pct + '%' : 'N/A')));
  return b;
}

export async function renderDashboard(container) {
  const wrap = el('div', 'cm-list');
  container.appendChild(wrap);
  wrap.appendChild(spinner('Loading summary…'));

  if (!S.dashboard) {
    try { S.dashboard = await teach().getAttendanceDashboard(S.classId, S.curriculumId); }
    catch (e) { wrap.innerHTML = ''; wrap.appendChild(el('div', 'cm-empty', 'Could not load summary.')); return; }
  }
  const m = S.dashboard;
  const th = m.thresholds;
  wrap.innerHTML = '';

  if (!m.attendanceList || !m.attendanceList.length) {
    const e = el('div', 'cm-empty');
    e.appendChild(icon('people_outline'));
    e.appendChild(el('span', null, 'You must register students before you can view the attendance dashboard.'));
    return wrap.appendChild(e);
  }

  m.attendanceList.forEach(student => {
    const c = el('div', 'cm-card ch-summary-card');
    const ic = el('span', 'cm-card__icon cm-card__icon--student'); ic.appendChild(icon('person'));
    ic.addEventListener('click', () => teach().openStudentRecord(S.classId, student.id));
    c.appendChild(ic);

    const body = el('span', 'cm-card__body');
    body.appendChild(el('span', 'cm-card__title',
      ((student.student_name || '') + ' ' + (student.student_surname || '')).trim() || '(student)'));

    const badges = el('span', 'ch-score-badges');
    // Each badge is gated by its own feature flag so a group that disabled e.g.
    // Scores doesn't see score badges here (mirrors the core dashboard).
    if (S.useAttendanceFeature) {
      badges.appendChild(pctBadge('how_to_reg', student.presentPercentage,
        badgeClass(student.presentPercentage, th.attendancePrimary, th.attendanceSecondary)));
    }
    if (S.useBehaviorFeature) {
      badges.appendChild(pctBadge('emoji_events', student.behaviorPercentage,
        badgeClass(student.behaviorPercentage, th.behaviorPrimary, th.behaviorSecondary)));
    }

    if (S.useScoresFeature) {
      if (!m.ignoreCurriculumsForTracking) {
        if (student.score != null) {
          badges.appendChild(pctBadge('grade', student.score,
            badgeClass(student.score, th.scoringPrimary, th.scoringSecondary)));
        }
      } else {
        m.currArray.forEach(cur => {
          const v = student.scores && student.scores[cur.labelSafe];
          if (v != null) {
            badges.appendChild(el('span',
              'ch-badge ' + badgeClass(v, th.scoringPrimary, th.scoringPrimary - th.cutoffRange),
              cur.label + ': ' + v + '%'));
          }
        });
      }
    }
    body.appendChild(badges);
    body.addEventListener('click', () => teach().openStudentRecord(S.classId, student.id));
    c.appendChild(body);
    wrap.appendChild(c);
  });
}
