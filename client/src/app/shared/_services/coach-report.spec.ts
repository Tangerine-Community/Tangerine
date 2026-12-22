import { summarise, ReportVisit } from './coach-report';

/**
 * The on-device coach dashboard. Each rule gets a case that would pass if it were just "count everything"
 * (skipped row, teacher seen twice, teacher not seen for months).
 */
describe('coach-report summarise', () => {

  const visit = (over: Partial<ReportVisit> = {}): ReportVisit => Object.assign({
    date: '2026-08-14T09:00:00.000Z',
    schoolId: 'school-a',
    teacherId: 'teacher-1',
    teacherLabel: 'A. Mwangi',
    outcomes: []
  }, over);

  const NOW = '2026-09-02T00:00:00.000Z';
  const run = (visits: Array<ReportVisit>) => summarise(visits, {now: NOW, staleDays: 60});

  it('counts visits, and counts teachers and schools once each however often they were seen', () => {
    const report = run([
      visit({date: '2026-08-01T00:00:00.000Z'}),
      visit({date: '2026-08-20T00:00:00.000Z'}),
      visit({teacherId: 'teacher-2', teacherLabel: 'B. Otieno'}),
      visit({schoolId: 'school-b', teacherId: 'teacher-3', teacherLabel: 'C. Diallo'})
    ]);
    expect(report.visits).toBe(4);
    expect(report.teachers).toBe(3);
    expect(report.schools).toBe(2);
  });

  it('counts only DISCUSSED outcomes in the praise share, the way the trend does', () => {
    const report = run([visit({outcomes: [
      {topic: 'pacing', tag: 'praise', discussed: true},
      {topic: 'grouping', tag: 'tip', discussed: true},
      // Proposed and skipped. It says the coach ran out of time, not that the teacher failed, so
      // it must not move the ratio a supervisor reads.
      {topic: 'questioning', tag: 'tip', discussed: false}
    ]})]);
    expect(report.byMonth.length).toBe(1);
    expect(report.byMonth[0].praise).toBe(1);
    expect(report.byMonth[0].tip).toBe(1);
  });

  it('buckets the praise share by month, oldest first', () => {
    const report = run([
      visit({date: '2026-08-03T00:00:00.000Z',
             outcomes: [{topic: 'pacing', tag: 'tip', discussed: true}]}),
      visit({date: '2026-06-11T00:00:00.000Z',
             outcomes: [{topic: 'pacing', tag: 'praise', discussed: true}]}),
      visit({date: '2026-06-28T00:00:00.000Z',
             outcomes: [{topic: 'grouping', tag: 'praise', discussed: true}]})
    ]);
    expect(report.byMonth.map(m => m.month)).toEqual(['2026-06', '2026-08']);
    expect(report.byMonth[0].praise).toBe(2);
    expect(report.byMonth[0].visits).toBe(2);
    expect(report.byMonth[1].tip).toBe(1);
  });

  it('reports proposed and discussed counts per topic, most-tipped first', () => {
    const report = run([
      visit({outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: true},
        {topic: 'pacing', tag: 'praise', discussed: true}
      ]}),
      visit({teacherId: 'teacher-2', outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: true},
        // Proposed, never raised: it counts as proposed and NOT as discussed, which is how an
        // author sees a trigger that keeps firing and keeps being skipped.
        {topic: 'pacing', tag: 'tip', discussed: false}
      ]})
    ]);
    expect(report.topics[0].topic).toBe('grouping');
    expect(report.topics[0].tips).toBe(2);
    expect(report.topics[0].proposed).toBe(2);
    const pacing = report.topics.find(t => t.topic === 'pacing');
    expect(pacing.proposed).toBe(2);
    expect(pacing.tips).toBe(0);
    expect(pacing.praises).toBe(1);
  });

  it('lists teachers not visited within the window, longest-unvisited first', () => {
    const report = run([
      visit({teacherId: 'teacher-1', teacherLabel: 'A', date: '2026-01-05T00:00:00.000Z'}),
      visit({teacherId: 'teacher-2', teacherLabel: 'B', date: '2026-04-05T00:00:00.000Z'}),
      visit({teacherId: 'teacher-3', teacherLabel: 'C', date: '2026-08-30T00:00:00.000Z'})
    ]);
    expect(report.stale.map(s => s.teacherId)).toEqual(['teacher-1', 'teacher-2']);
    expect(report.stale[0].days).toBe(240);
  });

  it('judges staleness by a teacher LAST visit, not by every visit they have had', () => {
    // Seen long ago and again last week. A per-visit test would list them; a per-teacher one
    // must not.
    const report = run([
      visit({teacherId: 'teacher-1', date: '2026-01-05T00:00:00.000Z'}),
      visit({teacherId: 'teacher-1', date: '2026-08-28T00:00:00.000Z'})
    ]);
    expect(report.stale).toEqual([]);
  });

  it('answers an empty report rather than throwing when nothing has been collected', () => {
    const report = run([]);
    expect(report.visits).toBe(0);
    expect(report.teachers).toBe(0);
    expect(report.byMonth).toEqual([]);
    expect(report.topics).toEqual([]);
    expect(report.stale).toEqual([]);
  });

  describe('each teacher, month by month', () => {

    // The grid is read down a column as well as across a row, so every teacher carries a cell for
    // every month in the report — a ragged row would put one teacher's August above another's
    // September.
    it('lays every teacher against the same months, with a gap where there was no visit', () => {
      const report = run([
        visit({date: '2026-07-04T00:00:00.000Z',
               outcomes: [{topic: 'pacing', tag: 'praise', discussed: true}]}),
        visit({date: '2026-09-01T00:00:00.000Z', teacherId: 'teacher-2', teacherLabel: 'B. Otieno',
               outcomes: [{topic: 'pacing', tag: 'tip', discussed: true}]})
      ]);
      expect(report.months).toEqual(['2026-07', '2026-08', '2026-09']);
      const mwangi = report.byTeacher.filter(row => row.teacherId === 'teacher-1')[0];
      expect(mwangi.label).toBe('A. Mwangi');
      expect(mwangi.cells.map(cell => cell && cell.praise)).toEqual([1, null, null]);
    });

    // Colour is the balance and the number is the volume, so both have to survive one cell — and
    // a skipped message counts towards neither, exactly as everywhere else.
    it('counts praise and tips per teacher per month, discussed only', () => {
      const report = run([
        visit({date: '2026-08-05T00:00:00.000Z', outcomes: [
          {topic: 'pacing', tag: 'praise', discussed: true},
          {topic: 'grouping', tag: 'tip', discussed: true},
          {topic: 'questioning', tag: 'tip', discussed: false}
        ]}),
        visit({date: '2026-08-19T00:00:00.000Z', outcomes: [
          {topic: 'pacing', tag: 'praise', discussed: true}
        ]})
      ]);
      expect(report.byTeacher[0].cells[0]).toEqual({praise: 2, tip: 1});
    });

    // A month nobody was visited in still has to exist, or the axis lies about the gap.
    it('fills the months between the first and the last, even with no visit in them', () => {
      const report = run([
        visit({date: '2026-06-10T00:00:00.000Z'}),
        visit({date: '2026-09-10T00:00:00.000Z'})
      ]);
      expect(report.months).toEqual(['2026-06', '2026-07', '2026-08', '2026-09']);
    });

  });

  /**
   * The Reports chart: one row per teacher, one dot per visit.
   *
   * The order IS the point of the screen: who has not been seen for too long, then who is at
   * risk, then everyone else. A coach reads the top of the list and goes.
   */
  describe('each teacher, visit by visit', () => {

    const tip = (topic, discussed = true) => ({topic, tag: 'tip', discussed});
    const praise = (topic, discussed = true) => ({topic, tag: 'praise', discussed});

    it('gives each teacher their visits oldest first, with the balance of each visit', () => {
      const report = run([
        visit({id: 'v2', date: '2026-08-20T00:00:00.000Z', outcomes: [praise('a'), praise('b', false), tip('c')]}),
        visit({id: 'v1', date: '2026-08-01T00:00:00.000Z', outcomes: [tip('a'), tip('b', false), praise('c')]})
      ]);
      const row = report.teacherRows[0];
      expect(row.visits.map(v => v.id)).toEqual(['v1', 'v2']);
      // Balance over everything the visit observed, discussed or not: it is about the teaching.
      expect(row.visits.map(v => v.level)).toEqual(['tip', 'praise']);
      expect(row.visits[1].praise).toBe(2);
      expect(row.visits[1].tip).toBe(1);
      expect(row.visits[1].discussed).toBe(2);
      expect(row.visits[1].total).toBe(3);
    });

    it('calls a visit with as many tips as praise even', () => {
      const report = run([visit({outcomes: [praise('a'), tip('b')]})]);
      expect(report.teacherRows[0].visits[0].level).toBe('even');
    });

    // On track = the topic's LATEST kind is praise. Counted over what the answers matched, when the
    // caller re-ran the conditions, so the quota on shown messages does not decide the score.
    it('counts topics on track by each topic latest kind, from the matched answers', () => {
      const report = run([
        visit({date: '2026-08-01T00:00:00.000Z', outcomes: [],
               matched: [{topic: 'a', tag: 'tip'}, {topic: 'b', tag: 'praise'}, {topic: 'c', tag: 'tip'}]}),
        visit({date: '2026-08-20T00:00:00.000Z', outcomes: [],
               matched: [{topic: 'a', tag: 'praise'}, {topic: 'b', tag: 'praise'}, {topic: 'b', tag: 'tip'}]})
      ]);
      const row = report.teacherRows[0];
      // a: tip then praise -> on track. b: praise and tip the same day -> not. c: still a tip.
      expect(row.observed).toBe(3);
      expect(row.onTrack).toBe(1);
    });

    it('falls back to the shown messages when no matched answers were passed', () => {
      const report = run([visit({outcomes: [praise('a'), tip('b', false)]})]);
      expect(report.teacherRows[0].observed).toBe(2);
      expect(report.teacherRows[0].onTrack).toBe(1);
    });

    it('marks a teacher overdue at the stale day count, and counts the days', () => {
      const report = summarise([
        visit({teacherId: 't-old', teacherLabel: 'Old', date: '2026-08-03T00:00:00.000Z'}),
        visit({teacherId: 't-new', teacherLabel: 'New', date: '2026-08-30T00:00:00.000Z'})
      ], {now: NOW, staleDays: 30});
      const old = report.teacherRows.find(r => r.teacherId === 't-old');
      expect(old.days).toBe(30);
      expect(old.overdue).toBe(true);
      expect(report.teacherRows.find(r => r.teacherId === 't-new').overdue).toBe(false);
    });

    it('carries the at-risk verdict the caller worked out, and nothing else', () => {
      const report = summarise([
        visit({teacherId: 't1', teacherLabel: 'One'}),
        visit({teacherId: 't2', teacherLabel: 'Two'}),
        visit({teacherId: 't3', teacherLabel: 'Three'})
      ], {now: NOW, staleDays: 60, trends: {t1: 'stuck', t2: 'improving', t3: 'slipping'}});
      const risk = id => report.teacherRows.find(r => r.teacherId === id).risk;
      expect(risk('t1')).toBe('stuck');
      expect(risk('t2')).toBe('');
      expect(risk('t3')).toBe('slipping');
    });

    // Owner 2026-10-19: every flagged teacher on top -- both flags first, then overdue, then at
    // risk (stuck or slipping), longest unseen first within each; then the rest by name.
    it('lists both flags first, then overdue, then at risk, then the rest by name', () => {
      const report = summarise([
        visit({teacherId: 'ok-b', teacherLabel: 'Bravo', date: '2026-08-30T00:00:00.000Z'}),
        visit({teacherId: 'ok-a', teacherLabel: 'Alpha', date: '2026-08-30T00:00:00.000Z'}),
        visit({teacherId: 'risk', teacherLabel: 'Zulu', date: '2026-08-30T00:00:00.000Z'}),
        visit({teacherId: 'both', teacherLabel: 'Both', date: '2026-07-20T00:00:00.000Z'}),
        visit({teacherId: 'late', teacherLabel: 'Late', date: '2026-07-10T00:00:00.000Z'}),
        visit({teacherId: 'later', teacherLabel: 'Later', date: '2026-06-01T00:00:00.000Z'})
      ], {now: NOW, staleDays: 30, trends: {risk: 'stuck', both: 'slipping'}});
      expect(report.teacherRows.map(r => r.teacherId)).toEqual(['both', 'later', 'late', 'risk', 'ok-a', 'ok-b']);
    });

  });

  // Owner 2026-10-27: a form that numbers its topics is scored out of all of them, so a topic never
  // observed counts as not yet on track rather than vanishing from the total.
  describe('numbered topics', () => {
    const TOPICS = ['1. Assessment', '2. Activities', '3. Materials'];

    it('scores out of every listed topic', () => {
      const report = summarise([visit({matched: [{topic: '1. Assessment', tag: 'praise'}]})],
        {now: NOW, staleDays: 60, topics: TOPICS});
      expect(report.teacherRows[0].observed).toBe(3);
      expect(report.teacherRows[0].onTrack).toBe(1);
    });

    it('lists a visit s messages in topic order', () => {
      const report = summarise([visit({outcomes: [
        {topic: '3. Materials', tag: 'tip', discussed: true},
        {topic: '1. Assessment', tag: 'praise', discussed: false}
      ]})], {now: NOW, staleDays: 60, topics: TOPICS});
      expect(report.teacherRows[0].visits[0].outcomes.map(o => o.topic)).toEqual(['1. Assessment', '3. Materials']);
    });
  });

  it('ignores a visit with an unreadable date rather than bucketing it under NaN', () => {
    const report = run([
      visit({date: 'not a date', outcomes: [{topic: 'pacing', tag: 'tip', discussed: true}]}),
      visit({date: '2026-08-14T00:00:00.000Z',
             outcomes: [{topic: 'pacing', tag: 'tip', discussed: true}]})
    ]);
    expect(report.byMonth.map(m => m.month)).toEqual(['2026-08']);
    // It still happened, and the topic was still raised — only the month is unknown.
    expect(report.visits).toBe(2);
    expect(report.topics[0].tips).toBe(2);
  });

});
