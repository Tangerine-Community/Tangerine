// Reports: dependency-free renders of the three Teach reports (Student Grouping, Task Report,
// Subtest) using the same facade models as the core Angular reports, with a sub-nav between them.
import { S } from './state.js';
import { el, icon, spinner, btn } from './dom.js';
import { teach } from './api.js';
import { render } from './app.js';

function tile(scoreText, title, colorClass, countText) {
  const c = el('div', 'rc-card');
  c.appendChild(el('div', 'rc-card__score', scoreText));
  c.appendChild(el('div', 'rc-card__title', title));
  if (countText != null) c.appendChild(el('div', 'rc-card__count', countText));
  c.appendChild(el('div', 'rc-card__bar rc-bar--' + (colorClass || 'none')));
  return c;
}

function subjectHead(label) { return el('div', 'rc-subjectblock__head', label); }

function subNav() {
  const nav = el('div', 'rc-subnav');
  const mk = (key, label) => btn('rc-subnav-btn' + (S.reportView === key ? ' rc-subnav-btn--active' : ''),
    [el('span', null, label)], () => { S.reportView = key; render(); });
  nav.appendChild(mk('grouping', 'Student Grouping'));
  nav.appendChild(mk('task', 'Task Report'));
  nav.appendChild(mk('subtest', 'Subtest'));
  return nav;
}

// ── Student Grouping ─────────────────────────────────────────────────────────
function studentCard(st, band, onClick) {
  const c = btn('rc-scard rc-scard--' + band.colorClass, [], onClick);
  c.appendChild(el('div', 'rc-scard__bar rc-bar--' + band.colorClass));
  c.appendChild(el('div', 'rc-scard__name', st.name));
  c.appendChild(el('div', 'rc-scard__score', st.display || ''));
  c.appendChild(el('div', 'rc-scard__status', band.status));
  return c;
}

function emptyCard(band, onClick) {
  const c = btn('rc-scard rc-scard--empty rc-scard--' + band.colorClass, [], onClick);
  c.appendChild(el('div', 'rc-scard__bar rc-bar--' + band.colorClass));
  c.appendChild(el('div', 'rc-scard__name rc-scard__name--empty', band.status));
  c.appendChild(el('div', 'rc-scard__score', '—'));
  c.appendChild(el('div', 'rc-scard__status', 'View feedback'));
  return c;
}

function subtaskVisible(sub) {
  if (S.reportBand === null || S.reportBand === undefined) return true;
  const band = (sub.bands || []).find(b => b.percentile === S.reportBand);
  if (!band) return false;
  return band.students.length > 0 || S.reportShowFeedback;
}

async function renderGrouping(wrap) {
  if (!S.reportGrouping) {
    try { S.reportGrouping = await teach().getGroupingReportAll(S.classId); }
    catch (e) { wrap.appendChild(el('div', 'cm-empty', 'Could not load report.')); return; }
  }
  const model = S.reportGrouping;

  // Controls: colour filter (dot-only) + "show feedback cards" toggle.
  const controls = el('div', 'rc-controls');
  const legend = el('div', 'rc-legend');
  const allBtn = btn('rc-legend-chip rc-legend-chip--all' + (S.reportBand == null ? ' rc-legend-chip--active' : ''),
    [el('span', null, 'All')], () => { S.reportBand = null; render(); });
  legend.appendChild(allBtn);
  (model.bandLegend || []).forEach(b => {
    const chip = btn('rc-legend-chip rc-legend-chip--dot' + (S.reportBand === b.percentile ? ' rc-legend-chip--active' : ''),
      [el('span', 'rc-legend-dot rc-bar--' + b.colorClass)],
      () => { S.reportBand = (S.reportBand === b.percentile ? null : b.percentile); render(); });
    chip.title = b.status;
    legend.appendChild(chip);
  });
  controls.appendChild(legend);
  const toggle = el('label', 'rc-toggle');
  const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!S.reportShowFeedback;
  cb.addEventListener('change', () => { S.reportShowFeedback = cb.checked; render(); });
  toggle.appendChild(cb); toggle.appendChild(el('span', null, 'Show feedback cards'));
  controls.appendChild(toggle);
  wrap.appendChild(controls);

  (model.subjects || []).forEach(subject => {
    const block = el('div', 'rc-subjectblock');
    block.appendChild(subjectHead(subject.label));

    const ov = subject.overview;
    if (ov) {
      const overview = el('div', 'rc-overview');
      const c1 = el('div', 'rc-ocard');
      c1.appendChild(el('div', 'rc-ocard__num', ov.studentsAssessed + '/' + ov.classSize));
      c1.appendChild(el('div', 'rc-ocard__label', 'Students Assessed'));
      overview.appendChild(c1);
      const c2 = el('div', 'rc-ocard');
      c2.appendChild(el('div', 'rc-ocard__num', ov.average !== null ? ov.average + '%' : '—'));
      c2.appendChild(el('div', 'rc-ocard__label', 'Class Average'));
      overview.appendChild(c2);
      if (ov.studentsToWatch && ov.studentsToWatch.length) {
        const c3 = el('div', 'rc-ocard rc-ocard--wide');
        c3.appendChild(el('div', 'rc-ocard__label', 'Students to watch'));
        const chips = el('div', 'rc-ocard__watch');
        ov.studentsToWatch.forEach(n => chips.appendChild(el('span', 'rc-watch-chip', n)));
        c3.appendChild(chips);
        overview.appendChild(c3);
      }
      if (ov.hardestSubtasks && ov.hardestSubtasks.length) {
        const c4 = el('div', 'rc-ocard rc-ocard--wide');
        c4.appendChild(el('div', 'rc-ocard__label', 'Needs the most attention'));
        const hardest = el('div', 'rc-ocard__hardest');
        ov.hardestSubtasks.forEach(h => {
          const row = el('div', 'rc-hard');
          row.appendChild(el('div', 'rc-hard__name', h.itemName));
          row.appendChild(el('div', 'rc-hard__avg', h.average + '%'));
          hardest.appendChild(row);
        });
        c4.appendChild(hardest);
        overview.appendChild(c4);
      }
      block.appendChild(overview);
    }

    (subject.subtasks || []).forEach(sub => {
      if (!subtaskVisible(sub)) return;
      const s = el('div', 'rc-subject');
      const head = el('div', 'rc-subject__head');
      head.appendChild(el('span', 'rc-subject__name', sub.itemName));
      if (sub.average !== null) {
        head.appendChild(el('span', 'rc-subject__avg rc-avg--' + sub.averageColorClass,
          'Average ' + sub.average + '% · ' + sub.studentsAssessed + '/' + sub.classSize));
      } else {
        head.appendChild(el('span', 'rc-subject__avg rc-avg--none', 'No results yet'));
      }
      s.appendChild(head);

      (sub.bands || []).forEach(band => {
        if (S.reportBand != null && band.percentile !== S.reportBand) return;
        if (!band.students.length && !S.reportShowFeedback) return;
        const rowWrap = el('div', 'rc-band');
        const row = el('div', 'rc-band__row');
        if (band.students.length) {
          band.students.forEach(st => row.appendChild(
            studentCard(st, band, () => openFeedback(subject.curriculumId, sub.itemId, band.percentile, st.name))));
        } else {
          row.appendChild(emptyCard(band, () => openFeedback(subject.curriculumId, sub.itemId, band.percentile, '')));
        }
        rowWrap.appendChild(row);
        s.appendChild(rowWrap);
      });
      block.appendChild(s);
    });
    wrap.appendChild(block);
  });
}

// ── Task Report ──────────────────────────────────────────────────────────────
async function renderTask(wrap) {
  if (!S.reportTask) {
    try { S.reportTask = await teach().getTaskReportAll(S.classId); }
    catch (e) { wrap.appendChild(el('div', 'cm-empty', 'Could not load report.')); return; }
  }
  const model = S.reportTask;

  // Colour filter (dot-only) — filters the student-grouping rows per subject.
  const controls = el('div', 'rc-controls');
  const legend = el('div', 'rc-legend');
  legend.appendChild(btn('rc-legend-chip rc-legend-chip--all' + (S.reportBand == null ? ' rc-legend-chip--active' : ''),
    [el('span', null, 'All')], () => { S.reportBand = null; render(); }));
  (model.bandLegend || []).forEach(b => {
    const chip = btn('rc-legend-chip rc-legend-chip--dot' + (S.reportBand === b.percentile ? ' rc-legend-chip--active' : ''),
      [el('span', 'rc-legend-dot rc-bar--' + b.colorClass)],
      () => { S.reportBand = (S.reportBand === b.percentile ? null : b.percentile); render(); });
    chip.title = b.status;
    legend.appendChild(chip);
  });
  controls.appendChild(legend);
  wrap.appendChild(controls);

  (model.subjects || []).forEach(subject => {
    const block = el('div', 'rc-subjectblock');
    block.appendChild(subjectHead(subject.label));

    if (subject.subtaskAverages && subject.subtaskAverages.length) {
      const sec = el('div', 'rc-subject');
      const head = el('div', 'rc-subject__head');
      head.appendChild(el('span', 'rc-subject__name', 'Subtask Averages'));
      sec.appendChild(head);
      const grid = el('div', 'rc-grid');
      subject.subtaskAverages.forEach(t => grid.appendChild(
        tile(t.average !== null ? t.average + '%' : '—', t.itemName, t.averageColorClass,
          t.studentsAssessed + '/' + t.classSize)));
      sec.appendChild(grid);
      block.appendChild(sec);
    }

    const gsec = el('div', 'rc-subject');
    const ghead = el('div', 'rc-subject__head');
    ghead.appendChild(el('span', 'rc-subject__name', 'Student Grouping'));
    gsec.appendChild(ghead);
    (subject.bands || []).forEach(band => {
      if (S.reportBand != null && band.percentile !== S.reportBand) return;
      if (!band.students.length) return;
      const rowWrap = el('div', 'rc-band');
      const row = el('div', 'rc-band__row');
      band.students.forEach(st => {
        const c = el('div', 'rc-scard rc-scard--' + band.colorClass);
        c.appendChild(el('div', 'rc-scard__bar rc-bar--' + band.colorClass));
        c.appendChild(el('div', 'rc-scard__name', st.name));
        c.appendChild(el('div', 'rc-scard__score', st.display || ''));
        c.appendChild(el('div', 'rc-scard__status', band.status));
        row.appendChild(c);
      });
      rowWrap.appendChild(row);
      gsec.appendChild(rowWrap);
    });
    block.appendChild(gsec);
    wrap.appendChild(block);
  });
}

// ── Subtest (per student) ────────────────────────────────────────────────────
async function renderSubtest(wrap) {
  if (!S.reportStudents) {
    try { S.reportStudents = await teach().getReportBarItems('students', 'current', { classId: S.classId }); }
    catch (e) { S.reportStudents = []; }
  }
  const students = S.reportStudents || [];
  if (!students.length) { wrap.appendChild(el('div', 'cm-empty', 'No students registered.')); return; }
  if (!S.reportStudentId || !students.find(s => s.id === S.reportStudentId)) {
    S.reportStudentId = students[0].id;
  }

  // Student selector bar.
  const bar = el('div', 'rc-studentbar');
  students.forEach(st => {
    bar.appendChild(btn('rc-studentbtn' + (st.id === S.reportStudentId ? ' rc-studentbtn--active' : ''),
      [icon('person'), el('span', null, st.label)],
      () => { S.reportStudentId = st.id; S.reportSubtest = null; render(); }));
  });
  wrap.appendChild(bar);

  if (!S.reportSubtest || S.reportSubtestFor !== S.reportStudentId) {
    try { S.reportSubtest = await teach().getSubtestReport(S.classId, S.reportStudentId); S.reportSubtestFor = S.reportStudentId; }
    catch (e) { wrap.appendChild(el('div', 'cm-empty', 'Could not load report.')); return; }
  }
  (S.reportSubtest || []).forEach(subject => {
    const block = el('div', 'rc-subjectblock');
    const head = el('div', 'rc-subject__head');
    head.appendChild(el('span', 'rc-subject__name', subject.label));
    if (subject.average !== null && subject.average !== undefined) {
      head.appendChild(el('span', 'rc-subject__avg rc-avg--' + subject.averageColorClass, 'Average ' + subject.average + '%'));
    } else {
      head.appendChild(el('span', 'rc-subject__avg rc-avg--none', 'No results yet'));
    }
    block.appendChild(head);
    const grid = el('div', 'rc-grid');
    (subject.cards || []).forEach(card => grid.appendChild(tile(card.display, card.title, card.colorClass)));
    block.appendChild(grid);
    wrap.appendChild(block);
  });
}

// ── Feedback modal (fullscreen) ──────────────────────────────────────────────
async function openFeedback(curriculumId, itemId, percentile, name) {
  let feedback = null;
  try {
    feedback = await teach().getFeedback(percentile, curriculumId, itemId);
    if (feedback) feedback.percentileRange = teach().calculatePercentileRange(percentile);
  } catch (e) {}

  const overlay = el('div', 'rc-fb-overlay');
  const panel = el('div', 'rc-fb-panel');
  const close = btn('rc-fb-close', [icon('close')], () => overlay.remove());
  panel.appendChild(close);
  const body = el('div', 'rc-fb-body');
  body.appendChild(el('div', 'rc-fb-title', 'Feedback'));
  if (name) body.appendChild(el('h2', 'rc-fb-student', 'Student: ' + name));
  if (feedback && feedback.percentileRange != null) {
    body.appendChild(el('h3', 'rc-fb-range', feedback.percentileRange + ' Percentile'));
  }
  const msg = el('div', 'rc-fb-message');
  const hasMessage = feedback && feedback.message && String(feedback.message).trim() !== '';
  if (hasMessage) {
    msg.innerHTML = feedback.message;               // trusted, author-authored HTML
  } else {
    msg.appendChild(el('p', 'rc-fb-empty', 'No feedback is available for this selection.'));
  }
  body.appendChild(msg);
  panel.appendChild(body);
  overlay.appendChild(panel);
  overlay.addEventListener('click', ev => { if (ev.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);

  // Run the author's customJSCode with the feedback container in scope, mirroring
  // the core FeedbackDialog (which evals it in ngOnInit).
  if (feedback && feedback.customJSCode) {
    try {
      const feedbackEl = msg;                       // eslint-disable-line no-unused-vars
      /* eslint-disable no-eval */
      (function () { eval(feedback.customJSCode); })();
    } catch (e) { /* author code error — leave the static message */ }
  }
}

export async function renderReports(container) {
  const wrap = el('div', 'rc-report');
  container.appendChild(wrap);
  wrap.appendChild(subNav());
  const body = el('div', 'rc-report__body');
  wrap.appendChild(body);
  body.appendChild(spinner('Loading report…'));

  const view = S.reportView || 'grouping';
  const target = el('div');
  if (view === 'grouping') await renderGrouping(target);
  else if (view === 'task') await renderTask(target);
  else await renderSubtest(target);

  body.innerHTML = '';
  body.appendChild(target);
}
