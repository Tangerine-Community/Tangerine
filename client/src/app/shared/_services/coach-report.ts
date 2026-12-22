import { VisitOutcome, TrendVerdict } from './feedback-selection';

/**
 * The on-device coach dashboard as pure arithmetic: `CoachApiService` reads the docs and hands them here.
 * Single-coach view only (one device, one coach's records); the cross-coach aggregate is server-side.
 */

/** One visit, with the identity the dashboard groups by. */
export interface ReportVisit {
  /** The response doc's id, so the screen can open the visit's form. */
  id?: string;
  date: string;
  schoolId: string;
  teacherId: string;
  teacherLabel: string;
  outcomes: Array<VisitOutcome>;
  /**
   * Every topic the visit's answers matched, with its kind -- the feedback conditions re-run on the
   * saved answers. Optional: without it the score falls back to the shown messages.
   */
  matched?: Array<{topic: string, tag: string}>;
}

/** One dot on the Reports chart: one visit, and which way it leaned. */
export interface TeacherVisitDot {
  id: string;
  date: string;
  /** More praise than tips, more tips than praise, or as many of each. Over everything observed. */
  level: 'praise' | 'tip' | 'even';
  praise: number;
  tip: number;
  discussed: number;
  total: number;
  outcomes: Array<VisitOutcome>;
}

/** One row on the Reports chart. */
export interface TeacherRow {
  teacherId: string;
  label: string;
  lastVisit: string;
  /** Whole days since the last visit. */
  days: number;
  /** `days` has reached the stale count. */
  overdue: boolean;
  /** The teacher's trend when it says something is wrong; '' otherwise. */
  risk: '' | 'stuck' | 'slipping';
  /** Topics whose latest kind is praise, out of every topic observed. */
  onTrack: number;
  observed: number;
  /** Oldest first, which is how the row reads as time. */
  visits: Array<TeacherVisitDot>;
}

export interface MonthRow {
  /** `YYYY-MM`. */
  month: string;
  visits: number;
  praise: number;
  tip: number;
}

export interface TopicRow {
  topic: string;
  /** How often the app put it in front of the coach. */
  proposed: number;
  /** How often it was actually raised, as a tip / as a praise. */
  tips: number;
  praises: number;
}

export interface StaleRow {
  teacherId: string;
  label: string;
  lastVisit: string;
  days: number;
}

/** What one teacher was told in one month. */
export interface TeacherMonthCell {
  praise: number;
  tip: number;
}

export interface TeacherMonthRow {
  teacherId: string;
  label: string;
  /** One entry per month in `CoachReport.months`, same order; `null` for a month with no visit. */
  cells: Array<TeacherMonthCell>;
}

export interface CoachReport {
  visits: number;
  teachers: number;
  schools: number;
  byMonth: Array<MonthRow>;
  topics: Array<TopicRow>;
  stale: Array<StaleRow>;
  /** Every month from the first visit to the last, `YYYY-MM`, with no gaps. */
  months: Array<string>;
  byTeacher: Array<TeacherMonthRow>;
  /** Overdue first, then at risk, then everyone else by name. */
  teacherRows: Array<TeacherRow>;
}

const PRAISE = 'praise';
const TIP = 'tip';
const DAY = 24 * 60 * 60 * 1000;

/**
 * How long a teacher goes unseen before the Reports screen calls it overdue.
 * The single default; the screen's chips override it.
 */
export const DEFAULT_STALE_DAYS = 30;

/** `YYYY-MM`, or '' for a stamp that is not a date — a visit still counts, its month does not. */
function monthOf(date: string): string {
  const time = Date.parse(date || '');
  if (isNaN(time)) { return ''; }
  return new Date(time).toISOString().substring(0, 7);
}

/** Every month from the first of these to the last, gaps included. `[]` for no months at all. */
function fillMonths(sorted: Array<string>): Array<string> {
  if (!sorted.length) { return []; }
  const out = [];
  const [firstYear, firstMonth] = sorted[0].split('-').map(Number);
  const last = sorted[sorted.length - 1];
  let year = firstYear;
  let month = firstMonth;
  // Bounded by the last month rather than by a count, and guarded so a corrupt pair cannot spin.
  for (let step = 0; step < 600; step++) {
    const key = year + '-' + (month < 10 ? '0' : '') + month;
    out.push(key);
    if (key === last) { return out; }
    month++;
    if (month > 12) { month = 1; year++; }
  }
  return out;
}

/** One visit as a dot: its counts, and which way it leaned. Messages in topic order when numbered. */
function asDot(visit: ReportVisit, topics: Array<string>): TeacherVisitDot {
  const rank = (topic: string) => topics.indexOf(topic) === -1 ? topics.length : topics.indexOf(topic);
  const outcomes = (visit.outcomes || []).slice().sort((a, b) => rank(a.topic) - rank(b.topic));
  const praise = outcomes.filter(o => o.tag === PRAISE).length;
  const tip = outcomes.filter(o => o.tag === TIP).length;
  return {
    id: visit.id || '',
    date: visit.date,
    level: praise > tip ? 'praise' : tip > praise ? 'tip' : 'even',
    praise,
    tip,
    discussed: outcomes.filter(o => o.discussed).length,
    total: outcomes.length,
    outcomes
  };
}

/**
 * One row per teacher for the Reports chart.
 * A topic counts once, by the kind its latest visit gave it (praise and tip together counts as tip),
 * read from `matched` when supplied. With numbered `topics` the score is out of all of them.
 */
function teacherRowsOf(rows: Array<ReportVisit>, now: number, staleDays: number,
                       trends: {[teacherId: string]: TrendVerdict}, topics: Array<string>): Array<TeacherRow> {
  const byTeacher: {[id: string]: Array<ReportVisit>} = {};
  rows.forEach(visit => {
    if (!visit.teacherId || isNaN(Date.parse(visit.date || ''))) { return; }
    (byTeacher[visit.teacherId] = byTeacher[visit.teacherId] || []).push(visit);
  });

  return Object.keys(byTeacher).map(teacherId => {
    const visits = byTeacher[teacherId].slice().sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const latest: {[topic: string]: string} = {};
    visits.forEach(visit => {
      const seen: {[topic: string]: string} = {};
      (visit.matched || visit.outcomes || []).forEach(o => {
        if (!o.topic) { return; }
        seen[o.topic] = seen[o.topic] === TIP || o.tag === TIP ? TIP : o.tag;
      });
      Object.assign(latest, seen);
    });
    const last = visits[visits.length - 1];
    const days = Math.floor((now - Date.parse(last.date)) / DAY);
    const verdict = trends[teacherId];
    return <TeacherRow>{
      teacherId,
      label: last.teacherLabel || teacherId,
      lastVisit: last.date,
      days,
      overdue: days >= staleDays,
      risk: verdict === 'stuck' || verdict === 'slipping' ? verdict : '',
      onTrack: (topics.length ? topics : Object.keys(latest)).filter(topic => latest[topic] === PRAISE).length,
      observed: topics.length || Object.keys(latest).length,
      visits: visits.map(visit => asDot(visit, topics))
    };
  }).sort((a, b) => {
    // Every flagged teacher on top (owner 2026-10-19): overdue AND at risk, then overdue, then at
    // risk, longest unseen first within each; then everyone else by name.
    const rank = row => row.overdue && row.risk ? 0 : row.overdue ? 1 : row.risk ? 2 : 3;
    return (rank(a) - rank(b)) || (rank(a) < 3 ? b.days - a.days : 0) || a.label.localeCompare(b.label);
  });
}

export function summarise(
  visits: Array<ReportVisit>,
  opts: {now: string, staleDays: number, trends?: {[teacherId: string]: TrendVerdict}, topics?: Array<string>}
): CoachReport {
  const rows = visits || [];
  const now = Date.parse(opts && opts.now) || Date.now();
  const staleDays = (opts && opts.staleDays) || DEFAULT_STALE_DAYS;

  const teachers: {[id: string]: string} = {};
  const lastSeen: {[id: string]: number} = {};
  const schools: {[id: string]: boolean} = {};
  const months: {[month: string]: MonthRow} = {};
  const topics: {[topic: string]: TopicRow} = {};
  // teacherId -> month -> what they were told that month.
  const perTeacher: {[teacherId: string]: {[month: string]: TeacherMonthCell}} = {};

  rows.forEach(visit => {
    if (visit.teacherId) { teachers[visit.teacherId] = visit.teacherLabel || visit.teacherId; }
    if (visit.schoolId) { schools[visit.schoolId] = true; }

    const time = Date.parse(visit.date || '');
    if (visit.teacherId && !isNaN(time)) {
      // A teacher's staleness is their LATEST visit. Keyed per visit it would list anyone who was
      // ever neglected, however recently they were last seen.
      lastSeen[visit.teacherId] = Math.max(lastSeen[visit.teacherId] || 0, time);
    }

    const month = monthOf(visit.date);
    let bucket: MonthRow = null;
    let cell: TeacherMonthCell = null;
    if (month) {
      bucket = months[month] || (months[month] = {month, visits: 0, praise: 0, tip: 0});
      bucket.visits++;
      if (visit.teacherId) {
        const byMonthForTeacher = perTeacher[visit.teacherId] || (perTeacher[visit.teacherId] = {});
        cell = byMonthForTeacher[month] || (byMonthForTeacher[month] = {praise: 0, tip: 0});
      }
    }

    (visit.outcomes || []).forEach(outcome => {
      const topic = outcome.topic;
      if (!topic) { return; }
      const row = topics[topic] || (topics[topic] = {topic, proposed: 0, tips: 0, praises: 0});
      row.proposed++;

      // Discussed only, exactly as the trend counts. A message proposed and skipped records that
      // the coach ran out of time; folding it into a praise-versus-tip ratio would read as the
      // teacher having been criticised for something nobody said to them.
      if (!outcome.discussed) { return; }
      if (outcome.tag === PRAISE) {
        row.praises++;
        if (bucket) { bucket.praise++; }
        if (cell) { cell.praise++; }
      } else if (outcome.tag === TIP) {
        row.tips++;
        if (bucket) { bucket.tip++; }
        if (cell) { cell.tip++; }
      }
    });
  });

  const byMonth = Object.keys(months).sort().map(month => months[month]);

  // Emit every month between the first and last, including empty ones, so the axis is a real timeline.
  const monthAxis = fillMonths(Object.keys(months).sort());

  const byTeacher = Object.keys(perTeacher)
    .map(teacherId => ({
      teacherId,
      label: teachers[teacherId] || teacherId,
      cells: monthAxis.map(month => perTeacher[teacherId][month] || null)
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const topicRows = Object.keys(topics)
    .map(topic => topics[topic])
    .sort((a, b) => (b.tips - a.tips) || (b.proposed - a.proposed) || a.topic.localeCompare(b.topic));

  const stale = Object.keys(lastSeen)
    .map(teacherId => ({
      teacherId,
      label: teachers[teacherId] || teacherId,
      lastVisit: new Date(lastSeen[teacherId]).toISOString(),
      days: Math.floor((now - lastSeen[teacherId]) / DAY)
    }))
    .filter(row => row.days > staleDays)
    .sort((a, b) => b.days - a.days);

  return {
    visits: rows.length,
    teachers: Object.keys(teachers).length,
    schools: Object.keys(schools).length,
    byMonth,
    topics: topicRows,
    stale,
    months: monthAxis,
    byTeacher,
    teacherRows: teacherRowsOf(rows, now, staleDays, (opts && opts.trends) || {}, (opts && opts.topics) || [])
  };
}
