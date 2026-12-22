import { CoachApiService } from './coach-api.service';

/**
 * CoachApiService: the gathering, not the judgement (rules are in feedback-selection.spec.ts).
 * Pins which view it reads, school/teacher levels, flat inputs to outcomes, and visit grouping.
 * Built by hand, not through TestBed.
 */

const LEVELS = ['Region', 'District', 'School', 'Teacher'];

/** One response, with feedback outcomes in the flat input shape the summary item writes. */
function response(opts: {
  formId?: string, school?: string, teacher?: string, date?: string,
  outcomes?: Array<{topic: string, tag: string, discussed: any, comment?: string, id?: string}>,
  archive?: boolean, archived?: boolean, labels?: boolean, complete?: boolean
}) {
  const inputs = [];
  (opts.outcomes || []).forEach((o, index) => {
    const slot = index + 1;
    inputs.push({name: `feedback_${slot}_topic`, value: o.topic});
    inputs.push({name: `feedback_${slot}_tag`, value: o.tag});
    inputs.push({name: `feedback_${slot}_discussed`, value: o.discussed});
    if (o.comment) { inputs.push({name: `feedback_${slot}_comment`, value: o.comment}); }
    // Written since the topic screen started showing the message a coach was given. A record made
    // before that has no id, which is why resolving one is allowed to fail.
    if (o.id) { inputs.push({name: `feedback_${slot}_id`, value: o.id}); }
  });
  if (opts.labels) {
    inputs.push({name: 'location', tagName: 'TANGY-LOCATION', value: [
      {level: 'School', value: opts.school, label: 'Kilimani Primary'},
      {level: 'Teacher', value: opts.teacher, label: 'A. Mwangi'}
    ]});
  }
  return {
    _id: `r-${opts.school}-${opts.teacher}-${opts.date}`,
    form: {id: opts.formId || 'observation'},
    archive: !!opts.archive,
    ...(opts.archived ? {archived: true} : {}),
    // A finished visit unless a spec says otherwise: Home lists only those.
    complete: opts.complete !== false,
    collectedAtDatetime: opts.date || '2026-08-01',
    collectedAt: {Region: 'R1', District: 'D1', School: opts.school, Teacher: opts.teacher},
    items: [{inputs}]
  };
}

/** A response as it exists BEFORE any sync: no collectedAt, only the location the form asked for. */
function unsyncedResponse(school, teacher, date) {
  const doc = <any>response({school, teacher, date, labels: true, outcomes: []});
  delete doc.collectedAt;
  return doc;
}

/** Records every view the service asks for, so a query to Teach's design doc cannot pass. */
function makeService(docs: Array<any>, opts: {
  items?: any, settings?: any, levels?: Array<string>,
  /** Which forms carry feedback. More than one is what proves a record is scoped to its own form. */
  feedbackForms?: Array<string>,
  /** One feedback file per form, for the specs where two forms word the same item differently. */
  files?: {[formId: string]: {items: Array<any>, settings: any}},
  appConfig?: any,
  /** Replaces forms.json outright, for the specs about which forms the picker offers. */
  forms?: Array<any>
} = {}) {
  const feedbackForms = opts.feedbackForms || ['observation'];
  const queried: Array<string> = [];
  let onChange = null;
  const db = {
    query: (view, params) => {
      queried.push(view);
      return Promise.resolve({
        // A COPY, as PouchDB hands back. Returning the live object would let a test mutate the
        // service's own cached list, and a staleness bug would be invisible to every spec.
        rows: docs.filter(d => d.form.id === params.key)
          .map(doc => ({doc: JSON.parse(JSON.stringify(doc))}))
      });
    },
    // PouchDB's live feed, reduced to the one event this service listens for.
    changes: () => ({on: (event, handler) => { if (event === 'change') { onChange = handler; } }})
  };
  let dbReads = 0;
  const userService = <any>{ getUserDatabase: () => { dbReads++; return Promise.resolve(db); } };
  const appConfigService = <any>{
    getAppConfig: () => Promise.resolve(opts.appConfig || {}),
    getLocationList: () => Promise.resolve({
      locationsLevels: opts.levels || LEVELS,
      locations: {
        R1: {id: 'R1', label: 'Region One', children: {
          D1: {id: 'D1', label: 'District One', children: {
            S1: {id: 'S1', label: 'Kilimani Primary', children: {
              T1: {id: 'T1', label: 'A. Mwangi'}
            }}
          }}
        }}
      }
    })
  };
  const feedbackService = <any>{
    getFormList: () => Promise.resolve(opts.forms || [
      {id: 'about'}, {id: 'user-profile'},
      {id: 'observation', title: 'Classroom observation'},
      {id: 'book-inventory', title: 'Book inventory'}
    ].concat(feedbackForms
      .filter(id => id !== 'observation')
      .map(id => (<any>{id, title: id})))),
    getFeedbackItems: formId =>
      Promise.resolve(feedbackForms.indexOf(formId) !== -1 ? (opts.items || [{id: 'x'}]) : []),
    getFeedbackFile: formId => Promise.resolve((opts.files && opts.files[formId])
      || {items: opts.items || [], settings: opts.settings || {}})
  };
  // Enough of TangyFormService for startResponse; the picker specs never reach it.
  const tangyFormService = <any>{
    getFormMarkup: () => Promise.resolve('<tangy-form id="observation"></tangy-form>'),
    saveResponse: doc => Promise.resolve(doc)
  };
  const service = new CoachApiService(userService, appConfigService, feedbackService, tangyFormService);
  return {service, queried, dbReads: () => dbReads, save: () => onChange && onChange({})};
}

describe('CoachApiService', () => {

  describe('which view it reads', () => {

    // A coach group does not enable `teach`, so _design/tangy-class is not installed. Querying it
    // would fail on exactly the groups this module is for.
    it('reads the core tangy-form view, never the class module s tangy-class', async () => {
      const {service, queried} = makeService([response({school: 'S1', teacher: 'T1'})]);
      await service.listSchools();
      expect(queried.length).toBeGreaterThan(0);
      queried.forEach(view => {
        expect(view.indexOf('tangy-form/')).toBe(0);
        expect(view.indexOf('tangy-class')).toBe(-1);
      });
    });

    // A book inventory is collected at the same school on the same day and observes nobody.
    it('reads only forms that carry feedback', async () => {
      const {service, queried} = makeService([response({school: 'S1', teacher: 'T1'})]);
      await service.listSchools();
      expect(queried.length).toBe(1);
    });

    it('reads once however many screens ask at the same time', async () => {
      const {service, dbReads} = makeService([response({school: 'S1', teacher: 'T1'})]);
      await Promise.all([service.listSchools(), service.listSchools(), service.getVisits('T1')]);
      expect(dbReads()).toBe(1);
    });

    // Home, the teacher record and Reports read visits here, not through listResponses. An unlisted
    // form is in none of them even when it carries feedback; an archived form's visits stay.
    it('reads no visits of an unlisted form and keeps an archived form\'s', async () => {
      const {service} = makeService([
        response({formId: 'observation', school: 'S1', teacher: 'T1', date: '2026-08-01'}),
        response({formId: 'hidden-obs', school: 'S1', teacher: 'T1', date: '2026-08-02'}),
        response({formId: 'old-obs', school: 'S1', teacher: 'T1', date: '2026-08-03'})
      ], {
        feedbackForms: ['observation', 'hidden-obs', 'old-obs'],
        forms: [
          {id: 'observation', title: 'Observation'},
          {id: 'hidden-obs', title: 'Hidden', listed: false},
          {id: 'old-obs', title: 'Old', archived: true}
        ]
      });
      expect((await service.getVisits('T1')).map(visit => visit.id).sort())
        .toEqual(['r-S1-T1-2026-08-01', 'r-S1-T1-2026-08-03']);
    });

    // TWO FLAGS, ONE STATE (owner, 2026-11-09): `archived` alone archives too; `archive` is being retired.
    it('skips responses archived by `archived` alone', async () => {
      const {service} = makeService([
        response({school: 'S1', teacher: 'T1', archived: true}),
        response({school: 'S2', teacher: 'T2'})
      ]);
      expect((await service.listSchools()).length).toBe(1);
    });

    it('skips archived responses', async () => {
      const {service} = makeService([
        response({school: 'S1', teacher: 'T1', archive: true})
      ]);
      expect((await service.listSchools()).length).toBe(0);
    });

  });

  /**
   * The teacher record's one panel: a line per topic, and under it what was actually said.
   * Every outcome is a step, discussed or not; the trend counts only what was discussed.
   */
  describe('topicHistory', () => {

    const ITEMS = [
      {id: 'fb-pace-fast', formItem: 'pacing', tag: 'tip', message: 'Slow down after each idea.'},
      {id: 'fb-pace-slow', formItem: 'pacing', tag: 'tip', message: 'Give the fast group more.'},
      {id: 'fb-pace-good', formItem: 'pacing', tag: 'praise', message: 'The pace suited the class.'},
      {id: 'fb-group-tip', formItem: 'grouping', tag: 'tip', message: 'Try two ability groups.'}
    ];

    const docs = [
      response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'pacing', tag: 'praise', discussed: 'on', comment: 'much better', id: 'fb-pace-good'},
        {topic: 'grouping', tag: 'tip', discussed: false, id: 'fb-group-tip'}
      ]}),
      response({school: 'S1', teacher: 'T1', date: '2026-07-01', outcomes: [
        {topic: 'pacing', tag: 'tip', discussed: 'on', comment: 'pause twice a lesson', id: 'fb-pace-fast'}
      ]})
    ];

    // Newest first, the owner s ruling: what a coach needs is what happened last.
    it('walks each topic newest first', async () => {
      const {service} = makeService(docs, {items: ITEMS});
      const lines = await service.topicHistory('T1', 'observation');
      const pacing = lines.find(line => line.topic === 'pacing');
      expect(pacing.steps.map(step => step.date)).toEqual(['2026-08-01', '2026-07-01']);
      expect(pacing.steps.map(step => step.tag)).toEqual(['praise', 'tip']);
    });

    it('keeps a proposed message that was never discussed', async () => {
      const {service} = makeService(docs, {items: ITEMS});
      const grouping = (await service.topicHistory('T1', 'observation'))
        .find(line => line.topic === 'grouping');
      expect(grouping.steps.length).toBe(1);
      expect(grouping.steps[0].discussed).toBe(false);
    });

    // Two tips share `pacing`, so only the stored id can say which one the coach was actually
    // handed. Guessing from topic and kind would show the wrong advice back to them.
    it('resolves each message by the id the visit recorded', async () => {
      const {service} = makeService(docs, {items: ITEMS});
      const pacing = (await service.topicHistory('T1', 'observation'))
        .find(line => line.topic === 'pacing');
      expect(pacing.steps[0].message).toBe('The pace suited the class.');
      expect(pacing.steps[1].message).toBe('Slow down after each idea.');
      expect(pacing.steps[1].comment).toBe('pause twice a lesson');
    });

    // Board C draws a column per visit, and two visits can share a date: the date cannot key a cell.
    it('names the visit each step came from', async () => {
      const {service} = makeService(docs, {items: ITEMS});
      const pacing = (await service.topicHistory('T1', 'observation'))
        .find(line => line.topic === 'pacing');
      expect(pacing.steps.map(step => step.visitId)).toEqual(['r-S1-T1-2026-08-01', 'r-S1-T1-2026-07-01']);
    });

    // A record written before the id was stored, or one whose item has since been deleted: show
    // nothing rather than the wrong message.
    it('leaves the message empty when the id is missing or unknown', async () => {
      const {service} = makeService([
        response({school: 'S1', teacher: 'T1', date: '2026-06-01', outcomes: [
          {topic: 'pacing', tag: 'tip', discussed: 'on', comment: 'kept'}
        ]})
      ], {items: ITEMS});
      const pacing = (await service.topicHistory('T1', 'observation'))
        .find(line => line.topic === 'pacing');
      expect(pacing.steps[0].message).toBe('');
      expect(pacing.steps[0].comment).toBe('kept');
    });

    // A topic that flipped is the one a coach needs to look at; a settled line can wait.
    it('puts the most volatile topic first', async () => {
      const {service} = makeService(docs, {items: ITEMS});
      const lines = await service.topicHistory('T1', 'observation');
      expect(lines.map(line => line.topic)).toEqual(['pacing', 'grouping']);
    });

    // Board C: each topic row says where it stands now, worked out from the DISCUSSED steps only,
    // and the rows that need the coach come first: stuck, slipped, still a tip, improving, steady.
    describe('where each topic stands', () => {
      const tip = (topic, discussed) => ({topic, tag: 'tip', discussed: discussed ? 'on' : false});
      const praise = (topic, discussed) => ({topic, tag: 'praise', discussed: discussed ? 'on' : false});
      const visits = [
        response({school: 'S1', teacher: 'T1', date: '2026-09-01', outcomes: [
          tip('stuck', true), tip('slip', true), tip('still', false), tip('better', true), praise('steady', false)]}),
        response({school: 'S1', teacher: 'T1', date: '2026-09-16', outcomes: [
          tip('stuck', false), praise('slip', true), tip('still', false), tip('better', true), praise('steady', true)]}),
        response({school: 'S1', teacher: 'T1', date: '2026-09-29', outcomes: [
          tip('stuck', true), tip('slip', false), tip('still', false), praise('better', true), praise('steady', true)]}),
        response({school: 'S1', teacher: 'T1', date: '2026-10-07', outcomes: [
          tip('stuck', false), tip('slip', true), tip('still', true), praise('better', false)]})
      ];

      it('names the status of every topic', async () => {
        const {service} = makeService(visits);
        const lines = await service.topicHistory('T1', 'observation');
        const status = {};
        lines.forEach(line => { status[line.topic] = line.status; });
        expect(status).toEqual({stuck: 'stuck', slip: 'slipped', still: 'stillTip', better: 'improved', steady: 'steady'});
      });

      it('counts how many visits in a row a stuck topic has been a tip', async () => {
        const {service} = makeService(visits);
        const stuck = (await service.topicHistory('T1', 'observation')).find(line => line.topic === 'stuck');
        expect(stuck.stuckFor).toBe(4);
      });

      it('puts the topics that need the coach first', async () => {
        const {service} = makeService(visits);
        const lines = await service.topicHistory('T1', 'observation');
        expect(lines.map(line => line.topic)).toEqual(['stuck', 'slip', 'still', 'better', 'steady']);
      });

      // A stuck or slipped topic offers its latest tip's nudge: the advice given is not landing.
      it('carries the latest tip s nudge on a stuck or slipped topic only', async () => {
        const items = [
          {id: 'a', formItem: 'pacing', tag: 'tip', message: 'Slow down.', nudge: 'old nudge'},
          {id: 'b', formItem: 'pacing', tag: 'tip', message: 'Pause.', nudge: 'Try a timer.'},
          {id: 'c', formItem: 'grouping', tag: 'praise', message: 'Good.'},
          {id: 'd', formItem: 'grouping', tag: 'tip', message: 'Pairs.', nudge: 'Seat them yourself.'},
          {id: 'e', formItem: 'praising', tag: 'tip', message: 'Praise more.', nudge: 'not now'},
          {id: 'f', formItem: 'praising', tag: 'praise', message: 'Well done.'}
        ];
        const {service} = makeService([
          response({school: 'S1', teacher: 'T1', date: '2026-09-01', outcomes: [
            {topic: 'pacing', tag: 'tip', discussed: 'on', id: 'a'},
            {topic: 'grouping', tag: 'praise', discussed: 'on', id: 'c'},
            {topic: 'praising', tag: 'tip', discussed: 'on', id: 'e'}]}),
          response({school: 'S1', teacher: 'T1', date: '2026-09-16', outcomes: [
            {topic: 'pacing', tag: 'tip', discussed: 'on', id: 'b'},
            {topic: 'grouping', tag: 'tip', discussed: 'on', id: 'd'},
            {topic: 'praising', tag: 'praise', discussed: 'on', id: 'f'}]})
        ], {items});
        const nudge = {};
        (await service.topicHistory('T1', 'observation')).forEach(line => { nudge[line.topic] = line.nudge; });
        expect(nudge).toEqual({pacing: 'Try a timer.', grouping: 'Seat them yourself.', praising: ''});
      });
    });

  });

  describe('levels', () => {

    it('takes the teacher as the leaf, the school as its parent, and the level above that', async () => {
      const {service} = makeService([]);
      expect(await service.levels())
        .toEqual({school: 'School', teacher: 'Teacher', parent: 'District'});
    });

    // Nothing above the school, so nothing to name -- NOT the school folded back in as its own
    // parent, which would put every school under a heading of its own name.
    it('survives a list with a single level', async () => {
      const {service} = makeService([], {levels: ['School']});
      expect(await service.levels())
        .toEqual({school: 'School', teacher: 'School', parent: ''});
    });

    it('leaves the parent empty for a two-level list', async () => {
      const {service} = makeService([], {levels: ['School', 'Teacher']});
      expect(await service.levels())
        .toEqual({school: 'School', teacher: 'Teacher', parent: ''});
    });

  });

  describe('outcomesOf', () => {

    it('reads a slot back out of the flat inputs', () => {
      const {service} = makeService([]);
      const doc = response({outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on', comment: 'try pairs'}]});
      expect(service.outcomesOf(doc)).toEqual([
        {topic: 'grouping', tag: 'tip', discussed: true, comment: 'try pairs', itemId: ''}
      ]);
    });

    // The not-discussed row has to survive, or neither the export nor the trend can tell a topic
    // that was skipped from one that was never proposed.
    it('keeps a proposed topic that was not discussed', () => {
      const {service} = makeService([]);
      const doc = response({outcomes: [{topic: 'pacing', tag: 'tip', discussed: ''}]});
      expect(service.outcomesOf(doc)).toEqual([
        {topic: 'pacing', tag: 'tip', discussed: false, comment: '', itemId: ''}
      ]);
    });

    it('orders slots numerically, not as strings', () => {
      const {service} = makeService([]);
      const doc = response({outcomes: [
        {topic: 'a', tag: 'tip', discussed: 'on'},
        {topic: 'b', tag: 'tip', discussed: 'on'},
        {topic: 'c', tag: 'tip', discussed: 'on'},
        {topic: 'd', tag: 'tip', discussed: 'on'},
        {topic: 'e', tag: 'tip', discussed: 'on'},
        {topic: 'f', tag: 'tip', discussed: 'on'},
        {topic: 'g', tag: 'tip', discussed: 'on'},
        {topic: 'h', tag: 'tip', discussed: 'on'},
        {topic: 'i', tag: 'tip', discussed: 'on'},
        {topic: 'j', tag: 'tip', discussed: 'on'},
        {topic: 'k', tag: 'tip', discussed: 'on'}
      ]});
      expect(service.outcomesOf(doc).map(o => o.topic))
        .toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k']);
    });

    it('ignores every other input on the form', () => {
      const {service} = makeService([]);
      const doc = <any>{items: [{inputs: [
        {name: 'q1', value: 'yes'},
        {name: 'feedback_notes', value: 'not a slot'},
        {name: 'feedback_1_topic', value: 'grouping'},
        {name: 'feedback_1_tag', value: 'praise'},
        {name: 'feedback_1_discussed', value: 'on'}
      ]}]};
      expect(service.outcomesOf(doc).map(o => o.topic)).toEqual(['grouping']);
    });

    it('answers empty for a response with no feedback at all', () => {
      const {service} = makeService([]);
      expect(service.outcomesOf(response({}))).toEqual([]);
    });

  });

  describe('listing', () => {

    const docs = [
      response({school: 'S1', teacher: 'T1', date: '2026-08-01', labels: true,
                outcomes: [{topic: 'grouping', tag: 'praise', discussed: 'on'}]}),
      response({school: 'S1', teacher: 'T1', date: '2026-07-01',
                outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on'}]}),
      response({school: 'S1', teacher: 'T2', date: '2026-07-15', outcomes: []}),
      response({school: 'S2', teacher: 'T3', date: '2026-06-01', outcomes: []})
    ];

    it('groups visits into schools with a teacher count and the latest date', async () => {
      const {service} = makeService(docs);
      const schools = await service.listSchools();
      const s1 = schools.find(s => s.id === 'S1');
      expect(schools.length).toBe(2);
      expect(s1.teacherCount).toBe(2);
      expect(s1.lastVisit).toBe('2026-08-01');
    });

    // A school dot is `none` both on a first visit and when no topic has been discussed twice.
    // Only the visit count separates them, and a screen that cannot separate them says
    // "First visit" over a school that has been visited three times.
    it('counts the visits a school holds, not just its teachers', async () => {
      const {service} = makeService(docs);
      const schools = await service.listSchools();
      expect(schools.find(s => s.id === 'S1').visitCount).toBe(3);
      expect(schools.find(s => s.id === 'S2').visitCount).toBe(1);
    });

    it('rolls a school dot up from its teachers', async () => {
      const {service} = makeService(docs);
      const s1 = (await service.listSchools()).find(s => s.id === 'S1');
      // T1 went tip then praise; T2 has one visit and no verdict, so it must not drag S1 flat.
      expect(s1.trend.verdict).toBe('improving');
    });

    it('lists a school s teachers with their own trend and visit count', async () => {
      const {service} = makeService(docs);
      const teachers = await service.listTeachers('S1');
      const t1 = teachers.find(t => t.id === 'T1');
      expect(teachers.length).toBe(2);
      expect(t1.visitCount).toBe(2);
      expect(t1.trend.verdict).toBe('improving');
      expect(teachers.find(t => t.id === 'T2').trend.verdict).toBe('none');
    });

    // The location input carries the label, so a school added on the device -- which is in no
    // location list -- still shows the name the coach typed.
    it('takes the label from the response own location input', async () => {
      const {service} = makeService(docs);
      expect((await service.listSchools()).find(s => s.id === 'S1').label).toBe('Kilimani Primary');
      expect((await service.listTeachers('S1')).find(t => t.id === 'T1').label).toBe('A. Mwangi');
    });

    it('falls back to the id when nothing recorded a label', async () => {
      const {service} = makeService(docs);
      expect((await service.listSchools()).find(s => s.id === 'S2').label).toBe('S2');
    });

    // Home lists completed visits only (owner 2026-10-19). A draft is reached from the + sheet's
    // Pending list, so a school or teacher seen only in a draft is not on Home yet.
    it('leaves drafts out of the school and teacher lists', async () => {
      const {service} = makeService(docs.concat([
        response({school: 'S1', teacher: 'T1', date: '2026-08-09', complete: false}),
        response({school: 'S1', teacher: 'T4', date: '2026-08-09', complete: false}),
        response({school: 'S9', teacher: 'T9', date: '2026-08-09', complete: false})
      ]));
      const schools = await service.listSchools();
      expect(schools.map(s => s.id).sort()).toEqual(['S1', 'S2']);
      const s1 = schools.find(s => s.id === 'S1');
      expect(s1.visitCount).toBe(3);
      expect(s1.teacherCount).toBe(2);
      expect(s1.lastVisit).toBe('2026-08-01');
      const teachers = await service.listTeachers('S1');
      expect(teachers.map(t => t.id).sort()).toEqual(['T1', 'T2']);
      expect(teachers.find(t => t.id === 'T1').visitCount).toBe(2);
    });

    it('returns a teacher visits newest first', async () => {
      const {service} = makeService(docs);
      expect((await service.getVisits('T1')).map(v => v.date)).toEqual(['2026-08-01', '2026-07-01']);
    });

    // The teacher record reads getVisits, topicHistory and getTeacherProgression: all three skip drafts.
    it('leaves drafts out of the teacher record', async () => {
      const {service} = makeService(docs.concat([response({school: 'S1', teacher: 'T1', date: '2026-08-09',
        complete: false, outcomes: [{topic: 'drafted', tag: 'tip', discussed: 'on'}]})]));
      expect((await service.getVisits('T1')).map(v => v.date)).toEqual(['2026-08-01', '2026-07-01']);
      expect((await service.topicHistory('T1')).map(line => line.topic)).not.toContain('drafted');
    });

  });

  describe('getFeedbackHistory', () => {

    const docs = [
      response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: 'on', comment: 'try pairs'},
        {topic: 'pacing', tag: 'tip', discussed: ''}
      ]})
    ];

    it('returns everything proposed by default', async () => {
      const {service} = makeService(docs);
      expect((await service.getFeedbackHistory('T1')).map(r => r.topic)).toEqual(['grouping', 'pacing']);
    });

    // What the pre-visit brief wants: what was actually said, not everything once proposed.
    it('returns only what was discussed when asked', async () => {
      const {service} = makeService(docs);
      const rows = await service.getFeedbackHistory('T1', {onlyDiscussed: true});
      expect(rows.map(r => r.topic)).toEqual(['grouping']);
      expect(rows[0].comment).toBe('try pairs');
      expect(rows[0].date).toBe('2026-08-01');
    });

  });

  describe('the trend window', () => {

    const threeVisits = [
      response({school: 'S1', teacher: 'T1', date: '2026-08-01',
                outcomes: [{topic: 'a', tag: 'praise', discussed: 'on'}]}),
      response({school: 'S1', teacher: 'T1', date: '2026-07-01',
                outcomes: [{topic: 'a', tag: 'praise', discussed: 'on'}]}),
      response({school: 'S1', teacher: 'T1', date: '2026-06-01',
                outcomes: [{topic: 'a', tag: 'tip', discussed: 'on'}]})
    ];

    it('defaults to two visits', async () => {
      const {service} = makeService(threeVisits);
      expect((await service.getTeacherProgression('T1')).verdict).toBe('holding');
    });

    it('honours the window the form configures', async () => {
      const {service} = makeService(threeVisits, {settings: {trendWindow: 3}});
      expect((await service.getTeacherProgression('T1', 'observation')).verdict).toBe('improving');
    });

  });

  describe('a response that has never been synced', () => {

    // collectedAt is written by the sync pass, so it is absent on everything a coach has just
    // saved. Grouping on it alone hid every observation made offline -- the schools list was
    // empty on a tablet holding several visits.
    it('groups on the form location when collectedAt is missing', async () => {
      const {service} = makeService([unsyncedResponse('S1', 'T1', '2026-08-01')]);
      const schools = await service.listSchools();
      expect(schools.length).toBe(1);
      expect(schools[0].id).toBe('S1');
      expect(schools[0].teacherCount).toBe(1);
    });

    it('lists the teacher too', async () => {
      const {service} = makeService([unsyncedResponse('S1', 'T1', '2026-08-01')]);
      expect((await service.listTeachers('S1')).map(t => t.id)).toEqual(['T1']);
      expect((await service.getVisits('T1')).length).toBe(1);
    });

    // Once sync stamps it, the two must agree -- collectedAt takes its value from the same input.
    it('prefers collectedAt once it exists', async () => {
      const {service} = makeService([response({school: 'S1', teacher: 'T1', date: '2026-08-01'})]);
      expect((await service.listSchools()).map(s => s.id)).toEqual(['S1']);
    });

  });

  describe('starting a response', () => {

    it('offers every listed form, and says which carry feedback', async () => {
      const {service} = makeService([]);
      const forms = await service.listStartableForms();
      // A coach does more than observe: the inventory belongs in the same picker.
      expect(forms.map(f => f.id)).toEqual(['observation', 'book-inventory']);
      expect(forms.find(f => f.id === 'observation').hasFeedback).toBe(true);
      expect(forms.find(f => f.id === 'book-inventory').hasFeedback).toBe(false);
    });

    // The platform forms are in forms.json and would otherwise be offered as things to start, and
    // probing each for a feedback file put a 404 per form in the network log.
    it('never offers the platform forms', async () => {
      const {service} = makeService([]);
      const ids = (await service.listStartableForms()).map(f => f.id);
      expect(ids).not.toContain('about');
      expect(ids).not.toContain('user-profile');
    });

    // Seen 2026-09-25: the archived book inventory was still on the + sheet. The editor's Archive
    // sets `archived: true` and leaves `listed` alone, so filtering on `listed` alone missed it.
    it('never offers an archived form or one marked listed: false', async () => {
      const {service} = makeService([], {forms: [
        {id: 'observation', title: 'Observation', listed: true},
        {id: 'book-inventory', title: 'Book inventory', listed: true, archived: true},
        {id: 'integration-digest', title: 'Integration Digest', listed: false, archived: true},
        {id: 'hidden-form', title: 'Hidden', listed: false}
      ]});
      const ids = (await service.listStartableForms()).map(f => f.id);
      expect(ids).toEqual(['observation']);
    });

    describe('the location it prefills', () => {

      it('walks the list down to a teacher, carrying every level and label', async () => {
        const {service} = makeService([]);
        expect(await service.locationPathTo('T1')).toEqual([
          {level: 'Region', value: 'R1', label: 'Region One'},
          {level: 'District', value: 'D1', label: 'District One'},
          {level: 'School', value: 'S1', label: 'Kilimani Primary'},
          {level: 'Teacher', value: 'T1', label: 'A. Mwangi'}
        ]);
      });

      // The school is the last level carrying a VALUE; the levels below it are still present,
      // empty, which is what keeps their selects on screen.
      it('stops at a school when that is as far as the coach drilled', async () => {
        const {service} = makeService([]);
        const path = await service.locationPathTo('S1');
        expect(path[2].value).toBe('S1');
        expect(path.filter(step => step.value).length).toBe(3);
      });

      // tangy-location renders one select per entry and only scaffolds missing levels when the value is empty,
      // so a partial path loses the Teacher select. Every level must be present; deeper ones carry no value.
      it('pads a partial path out to every level, so the deeper selects still render', async () => {
        const {service} = makeService([]);
        const path = await service.locationPathTo('S1');
        expect(path.map(step => step.level))
          .toEqual(['Region', 'District', 'School', 'Teacher']);
        expect(path[3]).toEqual({level: 'Teacher', value: '', label: ''});
      });

      it('leaves a full path alone rather than padding past the last level', async () => {
        const {service} = makeService([]);
        const path = await service.locationPathTo('T1');
        expect(path.length).toBe(4);
        expect(path[3].value).toBe('T1');
      });

      // A teacher added on the device is in no location list. Guessing a path for one would file
      // the visit under the wrong school, which is worse than not prefilling.
      it('answers null for an id the list does not have', async () => {
        const {service} = makeService([]);
        expect(await service.locationPathTo('not-in-the-list')).toBe(null);
        expect(await service.locationPathTo('')).toBe(null);
      });

    });

  });

  describe('summarySlots', () => {

    const items = [
      <any>{id: 'g', formItem: 'grouping', tag: 'tip', condition: "getValue('q1') === 'yes'",
            message: 'Try pairing stronger readers with weaker ones.'},
      <any>{id: 'p', formItem: 'pacing', tag: 'praise', condition: "getValue('q1') === 'yes'",
            message: 'Good pacing throughout.'}
    ];
    const YES = {q1: {name: 'q1', value: 'yes'}};

    // Slot order is the shortlist's order, and the shortlist fills praise first -- so the coach
    // opens on something that went well rather than on a correction. Authored order does not
    // survive into the summary, and nothing should assume it does.
    it('numbers the slots from one, praise first, and carries the message', async () => {
      const {service} = makeService([], {items});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES});
      expect(slots.map(s => s.slot)).toEqual([1, 2]);
      expect(slots[0].tag).toBe('praise');
      expect(slots[0].topic).toBe('pacing');
      expect(slots[0].message).toBe('Good pacing throughout.');
      expect(slots[1].topic).toBe('grouping');
      expect(slots[1].message).toBe('Try pairing stronger readers with weaker ones.');
    });

    // The point of the slot: the coach sees what they themselves said about this topic last time,
    // so the conversation continues instead of restarting.
    it('carries forward the last comment left on that topic', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: 'on', comment: 'agreed to try pairs'}
      ]})];
      const {service} = makeService(docs, {items});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      expect(slots.find(s => s.topic === 'grouping').previousComment).toBe('agreed to try pairs');
      expect(slots.find(s => s.topic === 'pacing').previousComment).toBe('');
    });

    it('takes the most recent comment when a topic has several', async () => {
      const docs = [
        response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
          {topic: 'grouping', tag: 'tip', discussed: 'on', comment: 'still mixed ability'}]}),
        response({school: 'S1', teacher: 'T1', date: '2026-07-01', outcomes: [
          {topic: 'grouping', tag: 'tip', discussed: 'on', comment: 'agreed to try pairs'}]})
      ];
      const {service} = makeService(docs, {items});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      expect(slots.find(s => s.topic === 'grouping').previousComment).toBe('still mixed ability');
    });

    // A comment on a topic that was proposed and skipped was never said out loud, so resurfacing
    // it would tell the coach they discussed something they did not.
    it('ignores a comment on a topic that was not discussed', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: '', comment: 'never raised'}
      ]})];
      const {service} = makeService(docs, {items});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      expect(slots.find(s => s.topic === 'grouping').previousComment).toBe('');
    });

    it('is empty when nothing matched', async () => {
      const {service} = makeService([], {items});
      expect(await service.summarySlots({
        formId: 'observation', inputs: {q1: {name: 'q1', value: 'no'}}
      })).toEqual([]);
    });

    // A tip again after a tip, or a tip after a praise, means the advice is not landing: the page
    // offers the item's authored nudge -- a different way in -- under the message (owner 2026-10-19).
    describe('the nudge', () => {
      const nudged = [
        <any>Object.assign({}, items[0], {nudge: 'Model it yourself with one group first.'}),
        <any>Object.assign({}, items[1], {nudge: 'never for a praise'})
      ];
      const lastVisit = tag => [response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'grouping', tag, discussed: 'on'}, {topic: 'pacing', tag: 'tip', discussed: 'on'}]})];
      const slotsAfter = async tag => (await makeService(lastVisit(tag), {items: nudged}).service
        .summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'}));

      it('carries the nudge when the topic was a tip last time too', async () => {
        expect((await slotsAfter('tip')).find(s => s.topic === 'grouping').nudge)
          .toBe('Model it yourself with one group first.');
      });

      it('carries the nudge when the topic slipped from a praise', async () => {
        expect((await slotsAfter('praise')).find(s => s.topic === 'grouping').nudge)
          .toBe('Model it yourself with one group first.');
      });

      it('leaves it empty for a praise, and for a topic not discussed last time', async () => {
        expect((await slotsAfter('tip')).find(s => s.topic === 'pacing').nudge).toBe('');
        const fresh = await makeService([], {items: nudged}).service
          .summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
        expect(fresh.every(s => s.nudge === '')).toBe(true);
      });
    });

    // The feedback page opens on what was agreed last time. A topic DISCUSSED on the last visit is
    // a follow-up, and follow-ups come first, so the conversation picks up where it stopped before
    // anything new is raised.
    it('puts a topic discussed on the last visit first, as a follow-up', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: 'on', comment: 'agreed to try pairs'}
      ]})];
      const {service} = makeService(docs, {items});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      expect(slots.map(s => s.topic)).toEqual(['grouping', 'pacing']);
      expect(slots.map(s => s.slot)).toEqual([1, 2]);
      expect(slots.map(s => s.followUp)).toEqual([true, false]);
      expect(slots[0].previousTag).toBe('tip');
      expect(slots[0].previousDate).toBe('2026-08-01');
      expect(slots[1].previousTag).toBe('');
      expect(slots[1].previousDate).toBe('');
    });

    // Proposed and skipped was never said out loud, so there is nothing to follow up.
    it('does not make a follow-up of a topic only proposed last time', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: ''}
      ]})];
      const {service} = makeService(docs, {items});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      expect(slots.every(s => !s.followUp)).toBe(true);
    });

    // "Follow up from last visit" means the LAST visit. A topic talked about two visits ago and not
    // since is new again today.
    it('follows up the last visit only', async () => {
      const docs = [
        response({school: 'S1', teacher: 'T1', date: '2026-08-10', outcomes: [
          {topic: 'pacing', tag: 'praise', discussed: 'on'}]}),
        response({school: 'S1', teacher: 'T1', date: '2026-07-01', outcomes: [
          {topic: 'grouping', tag: 'tip', discussed: 'on'}]})
      ];
      const {service} = makeService(docs, {items});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      expect(slots.find(s => s.topic === 'pacing').followUp).toBe(true);
      expect(slots.find(s => s.topic === 'grouping').followUp).toBe(false);
    });

    // The four cells of last time against today, named once here so the screen only paints them.
    it('names the change from the last visit to today', async () => {
      const four = [
        <any>{id: 'a', formItem: 'up', tag: 'praise', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'b', formItem: 'kept', tag: 'praise', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'c', formItem: 'down', tag: 'tip', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'd', formItem: 'open', tag: 'tip', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'e', formItem: 'fresh', tag: 'tip', condition: "getValue('q1') === 'yes'"}
      ];
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'up', tag: 'tip', discussed: 'on'},
        {topic: 'kept', tag: 'praise', discussed: 'on'},
        {topic: 'down', tag: 'praise', discussed: 'on'},
        {topic: 'open', tag: 'tip', discussed: 'on'}
      ]})];
      const {service} = makeService(docs, {items: four});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      const change = topic => slots.find(s => s.topic === topic).change;
      expect(change('up')).toBe('improved');
      expect(change('kept')).toBe('steady');
      expect(change('down')).toBe('slipped');
      expect(change('open')).toBe('stillTip');
      expect(change('fresh')).toBe('');
    });

    // Several tips can share a topic. The page paints them as ONE card, so they have to arrive side
    // by side -- the shortlist fills praise first and then tips in authored order, which can put
    // another topic between them.
    it('keeps messages on the same topic next to each other', async () => {
      const split = [
        <any>{id: 'a1', formItem: 'assess', tag: 'tip', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'g', formItem: 'grouping', tag: 'tip', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'a2', formItem: 'assess', tag: 'tip', condition: "getValue('q1') === 'yes'"}
      ];
      const {service} = makeService([], {items: split});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES});
      expect(slots.map(s => s.id)).toEqual(['a1', 'a2', 'g']);
      expect(slots.map(s => s.slot)).toEqual([1, 2, 3]);
    });

    // The visit being filled is already saved, so it is the newest in history; read as "last visit"
    // it would follow up itself and hide the real last visit.
    it('leaves the visit being filled out of its own history', async () => {
      const current = response({school: 'S1', teacher: 'T1', date: '2026-08-20', outcomes: [
        {topic: 'grouping', tag: 'tip', discussed: 'on', comment: 'said today'}
      ]});
      const docs = [current, response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'pacing', tag: 'praise', discussed: 'on', comment: 'keep it up'}
      ]})];
      const {service} = makeService(docs, {items});
      const slots = await service.summarySlots({
        formId: 'observation', inputs: YES, teacherId: 'T1', response: {_id: current._id}
      });
      expect(slots.find(s => s.topic === 'grouping').followUp).toBe(false);
      expect(slots.find(s => s.topic === 'grouping').previousComment).toBe('');
      expect(slots.find(s => s.topic === 'pacing').followUp).toBe(true);
      expect(slots.find(s => s.topic === 'pacing').previousDate).toBe('2026-08-01');
    });

  });

  describe('matchFeedback', () => {

    it('passes the form own rules and limits into the selection', async () => {
      const items = [
        <any>{id: 'stuck', formItem: 'grouping', tag: 'tip', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'other', formItem: 'pacing', tag: 'tip', condition: "getValue('q1') === 'yes'"}
      ];
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01',
                              outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on'}]})];
      const {service} = makeService(docs, {items, settings: {rules: {unresolved: true}, limits: {total: 1}}});
      const picked = await service.matchFeedback({
        formId: 'observation', inputs: {q1: {name: 'q1', value: 'yes'}}, teacherId: 'T1'
      });
      // The unresolved topic is forced past a total of one, so both survive.
      expect(picked.map(i => i.id)).toContain('stuck');
      expect(picked.length).toBe(2);
    });

    // - The rules read the LAST visit, and the visit being filled is already saved -- newest, and on
    // a fresh feedback page with no outcomes. Read as the last visit, it silenced `unresolved` and
    // `regression` for every observation filled on a device.
    it('reads the rules against the visit before this one, not this one', async () => {
      const items = [
        <any>{id: 'other', formItem: 'pacing', tag: 'tip', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'stuck', formItem: 'grouping', tag: 'tip', condition: "getValue('q1') === 'yes'"}
      ];
      const current = response({school: 'S1', teacher: 'T1', date: '2026-08-20', outcomes: []});
      const docs = [current, response({school: 'S1', teacher: 'T1', date: '2026-08-01',
                              outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on'}]})];
      const {service} = makeService(docs, {items, settings: {rules: {unresolved: true}, limits: {total: 1}}});
      const picked = await service.matchFeedback({
        formId: 'observation', inputs: {q1: {name: 'q1', value: 'yes'}}, teacherId: 'T1',
        response: {_id: current._id}
      });
      expect(picked.map(i => i.id)).toContain('stuck');
    });

    it('reads the inputs off a response when it is handed one', async () => {
      const items = [<any>{id: 'a', formItem: 'x', tag: 'tip', condition: "getValue('q1') === 'yes'"}];
      const {service} = makeService([], {items});
      const doc = <any>{items: [{inputs: [{name: 'q1', value: 'yes'}]}]};
      expect((await service.matchFeedback({formId: 'observation', response: doc})).length).toBe(1);
    });

  });

  describe('reportSummary', () => {

    const items = [
      <any>{id: 'p', formItem: 'pacing', tag: 'praise', condition: "getValue('q1') === 'yes'"},
      <any>{id: 'g', formItem: 'grouping', tag: 'tip', condition: "getValue('q1') === 'yes'"}
    ];
    const answered = (doc: any) => { doc.items[0].inputs.push({name: 'q1', value: 'yes'}); return doc; };

    // The quota decides what a coach was SHOWN, not how the teacher is doing. Only pacing made the
    // shortlist here, but the answers matched grouping as a tip too.
    it('scores a teacher on every topic the answers matched, not only the shown messages', async () => {
      const doc = answered(response({school: 'S1', teacher: 'T1', date: '2026-08-01',
        outcomes: [{topic: 'pacing', tag: 'praise', discussed: 'on'}]}));
      const {service} = makeService([doc], {items});
      const row = (await service.reportSummary()).teacherRows[0];
      expect(row.observed).toBe(2);
      expect(row.onTrack).toBe(1);
      expect(row.visits[0].id).toBe(doc._id);
    });

    it('reads the overdue count from the group coachProperties.staleDays, thirty when unset', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2020-01-01'})];
      const unset = makeService(docs, {items}).service;
      expect((await unset.reportSummary()).teacherRows[0].overdue).toBe(true);
      const generous = makeService(docs, {items, appConfig: {coachProperties: {staleDays: 100000}}}).service;
      expect((await generous.reportSummary()).teacherRows[0].overdue).toBe(false);
    });

    // At risk is the SAME verdict the school and teacher screens print, so the three never disagree.
    it('marks a teacher at risk by the trend every other screen shows', async () => {
      const docs = [
        response({school: 'S1', teacher: 'T1', date: '2026-08-20', outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on'}]}),
        response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on'}]})
      ];
      const {service} = makeService(docs, {items});
      expect((await service.reportSummary()).teacherRows[0].risk).toBe('stuck');
    });

    it('leaves drafts out of Reports', async () => {
      const done = response({school: 'S1', teacher: 'T1', date: '2026-08-01'});
      const {service} = makeService([done,
        response({school: 'S1', teacher: 'T1', date: '2026-08-20', complete: false}),
        response({school: 'S1', teacher: 'T9', date: '2026-08-20', complete: false})], {items});
      const rows = (await service.reportSummary()).teacherRows;
      expect(rows.map(row => row.teacherId)).toEqual(['T1']);
      expect(rows[0].visits.map(visit => visit.id)).toEqual([done._id]);
    });

  });

  describe('listResponses', () => {

    // The + is always opened from somewhere. A coach standing in one teacher's record and asking
    // to carry on with something means THIS teacher's something -- the whole device's list is
    // what Home is for, and reading it here is how a draft gets resumed against the wrong person.
    it('keeps only this teachers responses when a teacher is named', async () => {
      const docs = [
        response({school: 'S1', teacher: 'T1', date: '2026-08-01'}),
        response({school: 'S1', teacher: 'T2', date: '2026-08-02'})
      ];
      const {service} = makeService(docs);
      const rows = await service.listResponses({teacherId: 'T1'});
      expect(rows.length).toBe(1);
      expect(rows[0].id).toBe('r-S1-T1-2026-08-01');
    });

    it('keeps only this schools responses when a school is named', async () => {
      const docs = [
        response({school: 'S1', teacher: 'T1', date: '2026-08-01'}),
        response({school: 'S2', teacher: 'T9', date: '2026-08-02'})
      ];
      const {service} = makeService(docs);
      const rows = await service.listResponses({schoolId: 'S1'});
      expect(rows.map(row => row.id)).toEqual(['r-S1-T1-2026-08-01']);
    });

    // An unlisted form is hidden from every listing (digest rows lack `complete` and read as drafts).
    // An archived form only stops being startable; its existing records stay in the list.
    it('leaves out the responses of an unlisted form and keeps an archived form\'s', async () => {
      const forms = [
        {id: 'observation', title: 'Classroom observation'},
        {id: 'integration-digest', title: 'Integration Digest', listed: false, archived: true},
        {id: 'hidden-form', title: 'Hidden', listed: false},
        {id: 'old-form', title: 'Old', archived: true}
      ];
      const docs = [
        response({formId: 'observation', school: 'S1', teacher: 'T1', date: '2026-08-01'}),
        response({formId: 'integration-digest', school: 'S1', teacher: 'T1', date: '2026-08-02'}),
        response({formId: 'hidden-form', school: 'S1', teacher: 'T1', date: '2026-08-03'}),
        response({formId: 'old-form', school: 'S1', teacher: 'T1', date: '2026-08-04'})
      ];
      const {service} = makeService(docs, {forms});
      expect((await service.listResponses({})).map(row => row.formId).sort()).toEqual(['observation', 'old-form']);
    });

    // Opened from Home, where the coach has drilled into nothing, the list is the device.
    it('lists everything when neither is named', async () => {
      const docs = [
        response({school: 'S1', teacher: 'T1', date: '2026-08-01'}),
        response({school: 'S2', teacher: 'T9', date: '2026-08-02'})
      ];
      const {service} = makeService(docs);
      expect((await service.listResponses({})).length).toBe(2);
    });

    // An unsynced response has no collectedAt at all -- the location the coach picked on the form
    // is all there is -- and that is exactly the draft they are coming back to finish.
    it('scopes an unsynced draft by the location the form itself carries', async () => {
      const {service} = makeService([unsyncedResponse('S1', 'T1', '2026-08-01')]);
      expect((await service.listResponses({teacherId: 'T1'})).length).toBe(1);
      expect((await service.listResponses({teacherId: 'T2'})).length).toBe(0);
    });

    // A VISIT DATE IS NOT A RECORD DATE. The coach answers when the visit happened, and every
    // coach screen is built on that answer -- but this list is work done on this device, so a
    // visit dated last month and written up today belongs at today.
    it('stamps a row with when the record was made, not when the coach dated the visit', async () => {
      const doc = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-20'});
      doc.items[0].inputs.push({name: 'visit_date', type: 'date', value: '2026-06-01'});
      const {service} = makeService([doc]);
      const row = (await service.listResponses({}))[0];
      expect(row.date).toBe('2026-06-01');
      expect(row.at).toBe('2026-08-20');
    });

    // A visit is not finished when the form is. The coach still has to open the summary, agree
    // what was said and save it, and that second half leaves no trace in `complete` -- so a
    // submitted observation with nothing recorded looks identical to a fully delivered one.
    it('marks a submitted response whose feedback nobody recorded as not done', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', complete: true,
                              outcomes: [{topic: 'grouping', tag: 'tip', discussed: ''}]})];
      const {service} = makeService(docs);
      expect((await service.listResponses({}))[0].feedbackDone).toBe(false);
    });

    it('marks it done once one message is discussed', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', complete: true,
                              outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on'}]})];
      const {service} = makeService(docs);
      expect((await service.listResponses({}))[0].feedbackDone).toBe(true);
    });

    // - A form that carries no feedback at all -- the book inventory -- has no summary to fill in,
    // so it can never be waiting on one. Counting it as due would park every stock count on that
    // segment forever with nothing a coach could do to clear it.
    it('never holds a form that carries no feedback as due', async () => {
      const docs = [response({formId: 'book-inventory', school: 'S1', teacher: 'T1',
                              date: '2026-08-01', complete: true})];
      const {service} = makeService(docs);
      expect((await service.listResponses({}))[0].feedbackDone).toBe(true);
    });

    // Nothing is due before it is submitted; a draft belongs on Pending and nowhere else.
    it('never holds an unsubmitted draft as due', async () => {
      const docs = [response({school: 'S1', teacher: 'T1', date: '2026-08-01', complete: false})];
      const {service} = makeService(docs);
      expect((await service.listResponses({}))[0].feedbackDone).toBe(true);
    });

  });

  /**
   * The cache has to survive one screen and not one visit.
   *
   * Both halves matter together: drop the memo and every screen pays three reads; keep it past a
   * save and the coach is shown their own work as if it never happened.
   */
  describe('when it reads the database again', () => {

    // The bug this pins: ticked and commented on the device, blank on the record.
    it('sees a response the coach filled in while the app stayed open', async () => {
      const doc = response({
        school: 'S1', teacher: 'T1', date: '2026-08-01',
        outcomes: [{topic: 'grouping', tag: 'praise', discussed: ''}]
      });
      const {service, save} = makeService([doc]);
      // The clock stands still, so the reuse window can never expire here: if the second read sees
      // the saved answers, it is the change event that cleared the cache and nothing else.
      spyOn(Date, 'now').and.returnValue(1790000000000);

      const before = await service.getVisits('T1');
      expect(before[0].outcomes[0].discussed).toBe(false);

      // The coach ticks the box, types a comment and saves. The document in the database changes
      // underneath a service that already answered once.
      const inputs = doc.items[0].inputs;
      inputs.filter(i => i.name === 'feedback_1_discussed')[0].value = 'on';
      inputs.push({name: 'feedback_1_comment', value: 'Kept the groups mixed'});
      save();

      const after = await service.getVisits('T1');
      expect(after[0].outcomes[0].discussed).toBe(true);
      expect(after[0].outcomes[0].comment).toBe('Kept the groups mixed');
    });

    // The other side of the one above: the same edit with NO change event, inside the window, is
    // still answered from the cache. Without this, a service that simply never cached would pass
    // the change-event test too.
    it('keeps the cached list when the database changes but no event arrives inside the window', async () => {
      const doc = response({
        school: 'S1', teacher: 'T1', date: '2026-08-01',
        outcomes: [{topic: 'grouping', tag: 'praise', discussed: ''}]
      });
      const {service} = makeService([doc]);
      spyOn(Date, 'now').and.returnValue(1790000000000);

      expect((await service.getVisits('T1'))[0].outcomes[0].discussed).toBe(false);
      doc.items[0].inputs.filter(i => i.name === 'feedback_1_discussed')[0].value = 'on';
      expect((await service.getVisits('T1'))[0].outcomes[0].discussed).toBe(false);
    });

    // The coach's own data entry must reach the screens even when the feed stays silent, as it did
    // for sync on a fresh device. Filling a form always takes longer than the reuse window, so
    // coming back to a screen re-reads.
    it('sees what the coach entered on coming back to a screen, with no change event', async () => {
      const doc = response({
        school: 'S1', teacher: 'T1', date: '2026-08-01',
        outcomes: [{topic: 'grouping', tag: 'praise', discussed: ''}]
      });
      const {service} = makeService([doc]);
      let now = 1790000000000;
      spyOn(Date, 'now').and.callFake(() => now);

      expect((await service.getVisits('T1'))[0].outcomes[0].discussed).toBe(false);
      doc.items[0].inputs.filter(i => i.name === 'feedback_1_discussed')[0].value = 'on';
      now += 30 * 1000;
      expect((await service.getVisits('T1'))[0].outcomes[0].discussed).toBe(true);
    });

    // ...and it is still a cache: one screen asking three questions is one read.
    it('answers repeated questions from one read while nothing has changed', async () => {
      const {service, queried} = makeService([
        response({school: 'S1', teacher: 'T1', outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on'}]})
      ]);
      await service.getVisits('T1');
      const first = queried.length;
      await service.getVisits('T1');
      await service.listSchools();
      expect(queried.length).toBe(first);
    });

    // Home asked before the first sync, the sync wrote observations, and no change event arrived,
    // so Home and Reports stayed empty until the cache was cleared.
    it('sees visits a sync delivered even when no change event arrives', async () => {
      const docs: Array<any> = [];
      const {service} = makeService(docs);
      let now = 1790000000000;
      spyOn(Date, 'now').and.callFake(() => now);

      expect((await service.listSchools()).length).toBe(0);

      docs.push(response({school: 'S1', teacher: 'T1', outcomes: [{topic: 'pacing', tag: 'tip', discussed: ''}]}));
      now += 60 * 1000;

      expect((await service.listSchools()).length).toBe(1);
    });

  });

  /**
   * The brief is what a coach reads walking into the classroom, so it has to carry the words the
   * teacher actually heard -- a topic and a comment alone leave them reconstructing it.
   */
  describe('the message on a history row', () => {

    const ITEMS = [
      {id: 'i1', formItem: 'pacing', tag: 'tip', message: 'Slow down at the new word.'},
      {id: 'i2', formItem: 'pacing', tag: 'tip', message: 'Pick up the pace on revision.'}
    ];

    it('resolves it by id, so two tips on one topic cannot be confused', async () => {
      const {service} = makeService([response({
        school: 'S1', teacher: 'T1', date: '2026-08-02',
        outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on', comment: 'Agreed', id: 'i2'}]
      })], {items: ITEMS});

      const rows = await service.getFeedbackHistory('T1', {onlyDiscussed: true, formId: 'observation'});
      expect(rows.length).toBe(1);
      expect(rows[0].message).toBe('Pick up the pace on revision.');
    });

    // Every visit recorded before the id was stored. Silence is the only honest answer.
    it('leaves it empty when the record never said which message was shown', async () => {
      const {service} = makeService([response({
        school: 'S1', teacher: 'T1', date: '2026-08-02',
        outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on', comment: 'Agreed'}]
      })], {items: ITEMS});

      const rows = await service.getFeedbackHistory('T1', {onlyDiscussed: true, formId: 'observation'});
      expect(rows[0].message).toBe('');
    });

  });

  describe('the order a topic reads in', () => {

    // What a coach wants first is what happened last -- the same way the visits list reads.
    it('lists a topic s steps newest first while still measuring them in time order', async () => {
      const {service} = makeService([
        response({school: 'S1', teacher: 'T1', date: '2026-08-01',
          outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on'}]}),
        response({school: 'S1', teacher: 'T1', date: '2026-08-20',
          outcomes: [{topic: 'pacing', tag: 'praise', discussed: 'on'}]})
      ]);

      const lines = await service.topicHistory('T1', 'observation');
      expect(lines[0].steps.map(step => step.date)).toEqual(['2026-08-20', '2026-08-01']);
      // One change, and the latest word was praise -- neither reads backwards.
      expect(lines[0].flips).toBe(1);
      expect(lines[0].stillTip).toBe(false);
    });

  });

  describe('what the form decides for itself', () => {

    // A book inventory observes a storeroom, not a teacher.
    it('cuts the prefilled path to the levels the form asks for', () => {
      const {service} = makeService([]);
      const path = [
        {level: 'county', value: 'C1', label: 'County One'},
        {level: 'school', value: 'S1', label: 'Kilimani Primary'},
        {level: 'teacher', value: 'T1', label: 'A. Mwangi'}
      ];
      const fitted = (<any>service).fitToLevels(path, 'county,school');
      expect(fitted.map(step => step.level)).toEqual(['county', 'school']);
    });

    // Empty means the form asks for everything, so nothing is cut.
    it('leaves the path alone when the form declares no levels', () => {
      const {service} = makeService([]);
      const path = [{level: 'county', value: 'C1', label: 'County One'}];
      expect((<any>service).fitToLevels(path, '')).toEqual(path);
    });

    // Kept as an empty entry, never dropped: tangy-location renders one select per entry, so
    // cutting the tail off a partial path removes the select the coach still has to fill in.
    it('scaffolds a declared level the coach has not drilled to', () => {
      const {service} = makeService([]);
      const path = [{level: 'county', value: 'C1', label: 'County One'}];
      const fitted = (<any>service).fitToLevels(path, 'county,school,teacher');
      expect(fitted.map(step => step.level)).toEqual(['county', 'school', 'teacher']);
      expect(fitted[2].value).toBe('');
    });

  });

  /**
   * The level above a school, so Home can group by district. Read from the response's own location
   * value, so it works before a sync.
   */
  describe('the level above a school', () => {

    /** A response whose location input carries the WHOLE ancestor path, as tangy-location writes. */
    function withPath(path: Array<any>) {
      const doc = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-27', outcomes: []});
      // Named `teacher`, not `location` — the real group does, and the lookup is by SHAPE.
      doc.items[0].inputs.push({name: 'teacher', tagName: 'TANGY-LOCATION', value: path});
      return doc;
    }

    const FULL = [
      {level: 'Region', value: 'R1', label: 'Region One'},
      {level: 'District', value: 'D1', label: 'District One'},
      {level: 'School', value: 'S1', label: 'Kilimani Primary'},
      {level: 'Teacher', value: 'T1', label: 'A. Mwangi'}
    ];

    it('names the level above the school on each one it lists', async () => {
      const {service} = makeService([withPath(FULL)]);
      const school = (await service.listSchools())[0];
      expect(school.label).toBe('Kilimani Primary');
      expect(school.parentLabel).toBe('District One');
    });

    // A school added on the device may never have been drilled down to from a region, and a group
    // with two levels has nothing above the school at all. Empty, not undefined, so the card can
    // simply leave the second line off.
    it('answers empty when nothing recorded the level above', async () => {
      const {service} = makeService([withPath([
        {level: 'School', value: 'S1', label: 'Kilimani Primary'},
        {level: 'Teacher', value: 'T1', label: 'A. Mwangi'}
      ])]);
      expect((await service.listSchools())[0].parentLabel).toBe('');
    });

    it('answers empty for a group whose list has a single level', async () => {
      const {service} = makeService([withPath(FULL)], {levels: ['School']});
      expect((await service.listSchools())[0].parentLabel).toBe('');
    });

  });

  describe('the date a visit carries', () => {

    // The coach's first date answer dates the visit on every coach screen (Home, School, teacher record, brief).
    // The records list is pinned separately, in "stamps a row with when the record was made".
    const backEntered = () => {
      const doc = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-27', outcomes: []});
      doc.items[0].inputs.push(
        {name: 'visit_date', tagName: 'TANGY-INPUT', type: 'date', value: '2026-08-24'});
      return doc;
    };

    it('carries the date the coach gave the visit, not the moment of data entry', async () => {
      const {service} = makeService([backEntered()]);
      expect((await service.getVisits('T1'))[0].date).toBe('2026-08-24');
    });

    it('shows that date as the last visit on Home and on the school', async () => {
      const {service} = makeService([backEntered()]);
      expect((await service.listSchools())[0].lastVisit).toBe('2026-08-24');
      expect((await service.listTeachers('S1'))[0].lastVisit).toBe('2026-08-24');
    });

    // The brief reads the first row as "last time", so the order has to be the visits' own dates:
    // a visit made on the 20th and typed up on the 30th is still older than one made on the 25th.
    it('orders visits by the date the coach gave them', async () => {
      const lateEntry = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-30', outcomes: []});
      lateEntry.items[0].inputs.push(
        {name: 'visit_date', tagName: 'TANGY-INPUT', type: 'date', value: '2026-08-20'});
      const onTheDay = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-25', outcomes: []});
      const {service} = makeService([lateEntry, onTheDay]);
      expect((await service.getVisits('T1')).map(visit => visit.date))
        .toEqual(['2026-08-25', '2026-08-20']);
    });

    // The other half of the same rule, and the one that makes back-entry worth having: a June
    // visit typed up in August belongs in June on the report, whatever the record's own stamp says.
    it('still reports on the date the coach gave the visit', async () => {
      const doc = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-27',
                                 outcomes: [{topic: 'grouping', tag: 'tip', discussed: 'on'}]});
      doc.items[0].inputs.push(
        {name: 'visit_date', tagName: 'TANGY-INPUT', type: 'date', value: '2026-06-24'});
      const {service} = makeService([doc]);
      expect((await service.reportSummary()).months).toEqual(['2026-06']);
    });

    // A form that asks for no date -- the book inventory -- still dates its records.
    it('falls back to the stamp when the form asks for no date', async () => {
      const {service} = makeService([response({school: 'S1', teacher: 'T1', date: '2026-08-27',
        outcomes: []})]);
      expect((await service.getVisits('T1'))[0].date).toBe('2026-08-27');
    });

    // An empty answer is not an answer.
    it('ignores a date input the coach left blank', async () => {
      const doc = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-27', outcomes: []});
      doc.items[0].inputs.push(
        {name: 'visit_date', tagName: 'TANGY-INPUT', type: 'date', value: ''});
      const {service} = makeService([doc]);
      expect((await service.getVisits('T1'))[0].date).toBe('2026-08-27');
    });

    /**
     * A response that has only ever lived on the device.
     * Its only stamp is `tangerineModifiedOn`, an epoch number (`Date.now()`), which `Date.parse`
     * cannot read, so date handling must accept numbers.
     */
    function deviceStamped(at: number) {
      const doc = <any>response({school: 'S1', teacher: 'T1', outcomes: [
        {topic: 'Assessing learners', tag: 'tip', discussed: true}
      ]});
      delete doc.collectedAtDatetime;
      doc.tangerineModifiedOn = at;
      return doc;
    }

    it('dates a visit the device stamped with an epoch number', async () => {
      const {service} = makeService([deviceStamped(Date.parse('2026-08-24T09:00:00.000Z'))]);
      const date = (await service.getVisits('T1'))[0].date;
      expect(isNaN(Date.parse(date))).toBe(false);
      expect(String(date).substring(0, 7)).toBe('2026-08');
    });

    it('counts that visit into the month rows and the teacher grid', async () => {
      const {service} = makeService([deviceStamped(Date.parse('2026-08-24T09:00:00.000Z'))]);
      const report = await service.reportSummary({staleDays: 30});
      expect(report.byMonth.length).toBe(1);
      expect(report.byMonth[0].tip).toBe(1);
      expect(report.byTeacher.length).toBe(1);
    });

    /**
     * A time is not a date: `answeredDate` may pick a 'time' input ('08:30'), which is unreadable
     * as a day, so the visit falls back to its save-time stamp.
     */
    it('falls back to the stamp when the only date answer is not a readable date', async () => {
      const doc = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-27', outcomes: []});
      doc.items[0].inputs.push(
        {name: 'lesson_start', tagName: 'TANGY-INPUT', type: 'time', value: '08:30'});
      const {service} = makeService([doc]);
      expect((await service.getVisits('T1'))[0].date).toBe('2026-08-27');
    });

    // Every screen reads the one order this service sorts in, so a visit that lands on a fallback
    // stamp has to take its place among the rest rather than sinking to the bottom of the list.
    it('orders visits by the date each one lands on, not by the raw answer', async () => {
      const older = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-20', outcomes: []});
      const newer = <any>response({school: 'S1', teacher: 'T1', date: '2026-08-27', outcomes: []});
      newer.items[0].inputs.push(
        {name: 'lesson_start', tagName: 'TANGY-INPUT', type: 'time', value: '08:30'});
      const {service} = makeService([older, newer]);
      expect((await service.getVisits('T1')).map(visit => visit.date))
        .toEqual(['2026-08-27', '2026-08-20']);
    });

  });

  /**
   * A record belongs to one form: `getVisits` must be scoped by form id so charts, trend and
   * topic lines all use the same visits.
   */
  describe('scoping a record to one form', () => {

    const MIXED = () => [
      response({formId: 'observation', school: 'S1', teacher: 'T1', date: '2026-08-20',
        outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on', comment: 'from the observation'}]}),
      response({formId: 'mentoring', school: 'S1', teacher: 'T1', date: '2026-08-25',
        outcomes: [{topic: 'record keeping', tag: 'tip', discussed: 'on',
                    comment: 'from the mentoring visit'}]})
    ];
    const BOTH = {feedbackForms: ['observation', 'mentoring']};

    it('lists only the named form s visits', async () => {
      const {service} = makeService(MIXED(), BOTH);
      expect((await service.getVisits('T1', 'observation')).map(visit => visit.date))
        .toEqual(['2026-08-20']);
    });

    // Naming no form still means every form, which is what the picker and the reports read.
    it('lists every form s visits when none is named', async () => {
      const {service} = makeService(MIXED(), BOTH);
      expect((await service.getVisits('T1')).length).toBe(2);
    });

    it('keeps another form s topics out of the record', async () => {
      const {service} = makeService(MIXED(), BOTH);
      const lines = await service.topicHistory('T1', 'observation');
      expect(lines.map(line => line.topic)).toEqual(['pacing']);
    });

    // The dot is a verdict on this form's own observations. Netting another form's visits into it
    // reverses it here: on the observation alone the teacher improved, tip then praise.
    it('reads the trend over the named form alone', async () => {
      // On the observations alone, pacing went tip then praise: improving. Let the mentoring visit
      // in and the newest two become mentoring-tip against observation-praise: slipping.
      const {service} = makeService([
        response({formId: 'observation', school: 'S1', teacher: 'T1', date: '2026-08-01',
          outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on'}]}),
        response({formId: 'observation', school: 'S1', teacher: 'T1', date: '2026-08-20',
          outcomes: [{topic: 'pacing', tag: 'praise', discussed: 'on'}]}),
        response({formId: 'mentoring', school: 'S1', teacher: 'T1', date: '2026-08-25',
          outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on'}]})
      ], BOTH);
      expect((await service.getTeacherProgression('T1')).verdict).toBe('slipping');
      expect((await service.getTeacherProgression('T1', 'observation')).verdict).toBe('improving');
    });

    // What a coach agreed with this teacher, on THIS form. Quoting a line from another form's
    // visit tells them they agreed something they never discussed here.
    it('carries forward a comment only from the same form', async () => {
      const items = [
        <any>{id: 'p', formItem: 'pacing', tag: 'tip', condition: "getValue('q1') === 'yes'"},
        <any>{id: 'r', formItem: 'record keeping', tag: 'tip', condition: "getValue('q1') === 'yes'"}
      ];
      const {service} = makeService(MIXED(), {items, feedbackForms: BOTH.feedbackForms});
      const slots = await service.summarySlots({
        formId: 'observation', inputs: {q1: {name: 'q1', value: 'yes'}}, teacherId: 'T1'
      });
      expect(slots.find(s => s.topic === 'pacing').previousComment).toBe('from the observation');
      expect(slots.find(s => s.topic === 'record keeping').previousComment).toBe('');
    });

  });

  /**
   * No form id is configured: a form is an observation because it carries feedback. A group with
   * English and Swahili forms has one history, so wording and trend window come from each visit's own form.
   */
  describe('with no form named', () => {

    const TWINS = {
      feedbackForms: ['observation', 'observation-sw'],
      files: {
        'observation': {items: [<any>{id: 'p', message: 'Slow down'}], settings: {}},
        'observation-sw': {items: [<any>{id: 'p', message: 'Punguza kasi'}], settings: {trendWindow: 3}}
      }
    };
    const visits = () => [
      response({formId: 'observation', school: 'S1', teacher: 'T1', date: '2026-08-01',
        outcomes: [{topic: 'pacing', tag: 'tip', discussed: 'on', id: 'p'}]}),
      response({formId: 'observation', school: 'S1', teacher: 'T1', date: '2026-08-20',
        outcomes: [{topic: 'pacing', tag: 'praise', discussed: 'on', id: 'p'}]}),
      response({formId: 'observation-sw', school: 'S1', teacher: 'T1', date: '2026-08-25',
        outcomes: [{topic: 'pacing', tag: 'praise', discussed: 'on', id: 'p'}]})
    ];

    it('words each step of the record from its own form', async () => {
      const {service} = makeService(visits(), TWINS);
      const pacing = (await service.topicHistory('T1')).find(line => line.topic === 'pacing');
      expect(pacing.steps.map(step => step.message)).toEqual(['Punguza kasi', 'Slow down', 'Slow down']);
    });

    it('words each line of the brief from its own form', async () => {
      const {service} = makeService(visits(), TWINS);
      const rows = await service.getFeedbackHistory('T1', {onlyDiscussed: true});
      expect(rows.map(row => row.message)).toEqual(['Punguza kasi', 'Slow down', 'Slow down']);
    });

    // Window 3 (the Swahili file's) reaches back to the tip: improving. The default 2 sees praise
    // then praise: holding. The newest visit's form decides.
    it('reads the trend window from the newest visit s form', async () => {
      const {service} = makeService(visits(), TWINS);
      expect((await service.getTeacherProgression('T1')).verdict).toBe('improving');
      expect((await service.listTeachers('S1'))[0].trend.verdict).toBe('improving');
      expect((await service.listSchools())[0].trend.verdict).toBe('improving');
    });

  });

  /**
   * One default, not two. The Reports screen opens on 30 days; the service answered 60 to a caller
   * who omitted it, so the same question had two answers depending on who asked.
   */
  describe('the staleness window', () => {

    it('defaults to the window the Reports screen opens on', async () => {
      const daysAgo = days => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const {service} = makeService([
        response({school: 'S1', teacher: 'T1', date: daysAgo(45), outcomes: []})
      ]);
      expect((await service.reportSummary()).stale.length).toBe(1);
    });

  });

  /**
   * Five numbered topics matching the observation form; the feedback file maps `formItem`s to topics,
   * so old names still land and an unclaimed formItem is retired.
   */
  describe('numbered topics', () => {

    const TOPICS = [
      {topic: '1. Assessment', formItems: ['Assessing learners']},
      {topic: '2. Activities', formItems: ['Group activities']},
      {topic: '4. Use of the Tangerine tool', formItems: ['Using Tangerine:Teach', 'Tangerine:Teach check']}
    ];
    const when = "getValue('q1') === 'yes'";
    const items = [
      <any>{id: 'use', formItem: 'Using Tangerine:Teach', tag: 'praise', condition: when, message: 'Used it.'},
      <any>{id: 'chk', formItem: 'Tangerine:Teach check', tag: 'tip', condition: when, message: 'Show it.'},
      <any>{id: 'act', formItem: 'Group activities', tag: 'praise', condition: when, message: 'Good groups.'},
      <any>{id: 'ass', formItem: 'Assessing learners', tag: 'tip', condition: when, message: 'Assess more.'},
      <any>{id: 'old', formItem: 'grouping', tag: 'tip', condition: when, message: 'Retired.'}
    ];
    const settings = {topics: TOPICS, limits: {total: 10, praise: 10, tip: 10}};
    const YES = {q1: {name: 'q1', value: 'yes'}};

    it('reads a saved formItem as its numbered topic, and drops a retired one', async () => {
      const {service} = makeService([response({school: 'S1', teacher: 'T1', outcomes: [
        {topic: 'Tangerine:Teach check', tag: 'tip', discussed: 'on'},
        {topic: 'grouping', tag: 'tip', discussed: 'on'},
        {topic: '1. Assessment', tag: 'praise', discussed: 'on'}
      ]})], {items, settings});
      const visits = await service.getVisits('T1');
      expect(visits[0].outcomes.map(o => o.topic)).toEqual(['1. Assessment', '4. Use of the Tangerine tool']);
    });

    it('lists a visit\'s messages in topic number order, keeping saved order within a topic', async () => {
      const {service} = makeService([response({school: 'S1', teacher: 'T1', outcomes: [
        {topic: '1. Assessment', tag: 'tip', discussed: 'on'},
        {topic: 'Tangerine:Teach check', tag: 'tip', discussed: ''},
        {topic: '2. Activities', tag: 'praise', discussed: 'on'},
        {topic: 'Using Tangerine:Teach', tag: 'praise', discussed: ''}
      ]})], {items, settings});
      const visits = await service.getVisits('T1');
      expect(visits[0].outcomes.map(o => o.topic + ' ' + o.tag)).toEqual([
        '1. Assessment tip', '2. Activities praise',
        '4. Use of the Tangerine tool tip', '4. Use of the Tangerine tool praise']);
    });

    it('lists every topic on the teacher record in number order, observed or not', async () => {
      const {service} = makeService([response({school: 'S1', teacher: 'T1', outcomes: [
        {topic: 'Using Tangerine:Teach', tag: 'praise', discussed: 'on'},
        {topic: 'Tangerine:Teach check', tag: 'tip', discussed: ''},
        {topic: 'grouping', tag: 'tip', discussed: 'on'}
      ]})], {items, settings});
      const lines = await service.topicHistory('T1');
      expect(lines.map(line => line.topic)).toEqual(['1. Assessment', '2. Activities', '4. Use of the Tangerine tool']);
      expect(lines[0].steps).toEqual([]);
      expect(lines[2].steps.length).toBe(2);
    });

    it('orders the feedback page by topic number, follow-ups included, and offers no retired topic', async () => {
      const {service} = makeService([response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: [
        {topic: 'Tangerine:Teach check', tag: 'tip', discussed: 'on'}
      ]})], {items, settings});
      const slots = await service.summarySlots({formId: 'observation', inputs: YES, teacherId: 'T1'});
      expect(slots.map(s => s.topic)).toEqual(
        ['1. Assessment', '2. Activities', '4. Use of the Tangerine tool', '4. Use of the Tangerine tool']);
      expect(slots.map(s => s.slot)).toEqual([1, 2, 3, 4]);
      // Last visit's tip was saved under the old name and is still recognised as this topic's.
      expect(slots.filter(s => s.followUp).map(s => s.topic))
        .toEqual(['4. Use of the Tangerine tool', '4. Use of the Tangerine tool']);
    });

    it('scores Reports out of every numbered topic', async () => {
      const doc = response({school: 'S1', teacher: 'T1', date: '2026-08-01', outcomes: []});
      doc.items[0].inputs.push(<any>{name: 'q1', value: 'yes'});
      const {service} = makeService([doc], {items, settings});
      const row = (await service.reportSummary()).teacherRows[0];
      expect(row.observed).toBe(3);
      // Activities is praise; Assessment is a tip; topic 4 matched a praise and a tip, which is a tip.
      expect(row.onTrack).toBe(1);
    });

  });

});
