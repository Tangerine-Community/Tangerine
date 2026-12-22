// Selected-mode action bar: back arrow, nav hub (Curriculum/Attendance/Behavior/
// Scores), cog menu, and the breadcrumb subheader (class › subject chips).
import { S } from './state.js';
import { el, icon, btn } from './dom.js';
import { teach } from './api.js';
import { goToStep } from './wizard.js';
import { render } from './app.js';

function navBtn(iconName, label, active, onClick) {
  return btn('ch-nav-btn' + (active ? ' ch-nav-btn--active' : ''), [icon(iconName), el('span', null, label)], onClick);
}
function menuItem(iconName, label, onClick) {
  return btn('ch-menu-item', [icon(iconName), el('span', null, label)], onClick);
}

export function renderActionBar(container) {
  const bar = el('div', 'ch-action-bar');
  bar.appendChild(btn('ch-back ch-back--bar', [icon('arrow_back')], () => goToStep('subject')));

  const go = tab => { S.activeTab = tab; render(); };
  const hub = el('div', 'ch-nav-hub');
  hub.appendChild(navBtn('school', 'Curriculum', S.activeTab === 'curriculum', () => go('curriculum')));
  if (S.useAttendanceFeature) hub.appendChild(navBtn('how_to_reg', 'Attendance', S.activeTab === 'attendance', () => go('attendance')));
  if (S.useBehaviorFeature) hub.appendChild(navBtn('emoji_events', 'Behavior', S.activeTab === 'behavior', () => go('behavior')));
  if (S.useScoresFeature) hub.appendChild(navBtn('grade', 'Scores', S.activeTab === 'scores', () => go('scores')));
  bar.appendChild(hub);
  bar.appendChild(el('span', 'ch-flex-spacer'));

  // cog menu
  const cogWrap = el('div', 'ch-cog-wrap');
  const menu = el('div', 'ch-menu');
  const cog = btn('ch-cog-btn', [icon('settings')], ev => { ev.stopPropagation(); menu.classList.toggle('ch-menu--open'); });
  menu.appendChild(menuItem('add_circle_outline', 'Add Class', async () => {
    // Snapshot existing class ids so, on return, boot() can detect the new class
    // and drop the teacher straight into its context (not the grade wizard).
    try { S.knownClassIds = (await teach().listClasses()).map(c => c.id); } catch (e) { S.knownClassIds = null; }
    teach().openClassRegistration();
  }));
  menu.appendChild(menuItem('person_add', 'Add Student', () => teach().openStudentRegistration(S.classId)));
  if (S.showAttendanceDashboard) menu.appendChild(menuItem('summarize', 'Attendance Dashboard', () => { S.activeTab = 'dashboard'; render(); }));
  menu.appendChild(el('div', 'ch-menu-divider'));
  menu.appendChild(menuItem('tune', 'Settings', () => teach().openSettings()));
  cogWrap.appendChild(cog); cogWrap.appendChild(menu);
  document.addEventListener('click', () => menu.classList.remove('ch-menu--open'), { once: true });
  bar.appendChild(cogWrap);

  container.appendChild(bar);

  // Single subheader row (mirrors the core class-header): page title · date on the
  // LEFT, breadcrumb chips (class › subject) on the RIGHT.
  const PAGE_LABELS = { attendance: 'Attendance', behavior: 'Behavior', scores: 'Scores', dashboard: 'Attendance Dashboard', reports: 'Reports' };
  const pageLabel = PAGE_LABELS[S.activeTab] || 'Curriculum';
  const sub = el('div', 'ch-subheader');
  sub.appendChild(el('span', 'ch-sub-page', pageLabel));
  appendDate(sub);
  sub.appendChild(el('span', 'ch-sub-spacer'));
  if (S.classLabel) {
    sub.appendChild(btn('ch-chip', [document.createTextNode(S.classLabel)], () => goToStep('class')));
  }
  if (S.classLabel && S.curriculumLabel) sub.appendChild(el('span', 'ch-bc-sep', '›'));
  if (S.curriculumLabel) {
    sub.appendChild(btn('ch-chip ch-chip--subject', [document.createTextNode(S.curriculumLabel)], () => goToStep('subject')));
  }
  container.appendChild(sub);
}

function todayISO() { return new Date().toISOString().slice(0, 10); }

// Date is only shown on date-scoped views: attendance gets an editable picker,
// behavior shows today read-only (core has no behavior date selection).
function appendDate(sub) {
  if (S.activeTab === 'attendance') {
    sub.appendChild(el('span', 'ch-sub-sep', '·'));
    const wrap = el('label', 'ch-sub-date');
    wrap.appendChild(icon('calendar_today'));
    const input = el('input', 'ch-sub-date__input');
    input.type = 'date';
    input.value = S.attendanceDate || todayISO();
    input.disabled = !S.editableAttendanceDate;
    input.addEventListener('change', () => {
      S.attendanceDate = input.value || todayISO();
      S.attendance = null;
      render();
    });
    wrap.appendChild(input);
    sub.appendChild(wrap);
  } else if (S.activeTab === 'behavior') {
    sub.appendChild(el('span', 'ch-sub-sep', '·'));
    const wrap = el('span', 'ch-sub-date ch-sub-date--static');
    wrap.appendChild(icon('calendar_today'));
    wrap.appendChild(el('span', null, todayISO()));
    sub.appendChild(wrap);
  }
}
