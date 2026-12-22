import {
  selectFeedback, matchItems, applyRules, applyQuotas, holdBack, trend, rollUpTrend
} from './feedback-selection';
import { FEEDBACK_ALL_PERCENTILES } from '../../class/feedback';

/**
 * The three-stage selection and the trend, tested as pure functions.
 * No TestBed: going through the injector drags in a circular import that is fatal under the test builder.
 */

const praise = (id, topic, condition = '') =>
  (<any>{id, formItem: topic, tag: 'praise', condition, message: id});
const tip = (id, topic, condition = '') =>
  (<any>{id, formItem: topic, tag: 'tip', condition, message: id});

/** One past visit, in the shape the response doc stores. Newest first. */
const visit = (date, outcomes) => (<any>{date, outcomes});
const outcome = (topic, tag, discussed) => ({topic, tag, discussed});

const YES = {q1: {name: 'q1', value: 'yes'}};
const NO = {q1: {name: 'q1', value: 'no'}};

describe('matchItems', () => {

  it('fires an item whose condition matches', () => {
    const items = [tip('a', 'grouping', "getValue('q1') === 'yes'")];
    expect(matchItems(items, YES, null).map(i => i.id)).toEqual(['a']);
    expect(matchItems(items, NO, null)).toEqual([]);
  });

  // Teach's own items have no condition at all, and must keep firing on the band alone.
  it('falls back to band matching when an item has no condition', () => {
    const items = [<any>{id: 'a', formItem: 'x', tag: 'lesson', percentile: 2}];
    expect(matchItems(items, {}, 2).map(i => i.id)).toEqual(['a']);
    expect(matchItems(items, {}, 3)).toEqual([]);
  });

  it('compares the band as a string on both sides', () => {
    const items = [<any>{id: 'a', formItem: 'x', percentile: '2'}];
    expect(matchItems(items, {}, 2).map(i => i.id)).toEqual(['a']);
  });

  it('matches an all-bands item at any band', () => {
    const items = [<any>{id: 'a', formItem: 'x', percentile: 'all'}];
    expect(matchItems(items, {}, 0).map(i => i.id)).toEqual(['a']);
    expect(matchItems(items, {}, 4).map(i => i.id)).toEqual(['a']);
  });

  // An item carrying both narrows itself: the answers AND the score have to agree.
  it('requires both when an item has a condition and a band', () => {
    const items = [<any>{id: 'a', formItem: 'x', percentile: 2, condition: "getValue('q1') === 'yes'"}];
    expect(matchItems(items, YES, 2).map(i => i.id)).toEqual(['a']);
    expect(matchItems(items, YES, 3)).toEqual([]);
    expect(matchItems(items, NO, 2)).toEqual([]);
  });

  // A coach observation has no score at all, so a band-only item cannot answer for it.
  it('never fires a band-only item when there is no score', () => {
    const items = [<any>{id: 'a', formItem: 'x', percentile: 2}];
    expect(matchItems(items, {}, null)).toEqual([]);
  });

  // The case that actually needs the missing-score guard: a numbered band is already rejected by
  // the string comparison, but "all ranges" would otherwise match anything -- including an
  // observation that has no ranges at all because it was never scored.
  it('never fires an all-bands item when there is no score', () => {
    const items = [<any>{id: 'a', formItem: 'x', percentile: FEEDBACK_ALL_PERCENTILES}];
    expect(matchItems(items, {}, null)).toEqual([]);
    expect(matchItems(items, {}, undefined)).toEqual([]);
    expect(matchItems(items, {}, '')).toEqual([]);
  });

  it('drops an item whose condition throws rather than taking the summary down', () => {
    const items = [tip('a', 'x', 'not javascript at all !!!'), tip('b', 'y', "getValue('q1') === 'yes'")];
    expect(matchItems(items, YES, null).map(i => i.id)).toEqual(['b']);
  });

});

describe('applyRules', () => {

  const matched = [tip('t1', 'grouping'), tip('t2', 'pacing'), tip('t3', 'questioning')];

  it('forces a topic that was a praise last visit and is a tip now', () => {
    const history = [visit('2026-08-01', [outcome('pacing', 'praise', true)])];
    expect(applyRules(matched, history, {regression: true})).toEqual(['t2']);
  });

  it('forces a topic discussed last visit that is still a tip', () => {
    const history = [visit('2026-08-01', [outcome('grouping', 'tip', true)])];
    expect(applyRules(matched, history, {unresolved: true})).toEqual(['t1']);
  });

  // A topic proposed last visit but never discussed is not unresolved -- nobody raised it.
  it('ignores a topic that was proposed last visit but not discussed', () => {
    const history = [visit('2026-08-01', [outcome('grouping', 'tip', false)])];
    expect(applyRules(matched, history, {unresolved: true})).toEqual([]);
  });

  it('forces nothing when the rule is switched off', () => {
    const history = [visit('2026-08-01', [outcome('grouping', 'tip', true)])];
    expect(applyRules(matched, history, {})).toEqual([]);
  });

  it('reads only the most recent visit', () => {
    const history = [
      visit('2026-08-01', [outcome('grouping', 'tip', true)]),
      visit('2026-07-01', [outcome('pacing', 'tip', true)])
    ];
    expect(applyRules(matched, history, {unresolved: true})).toEqual(['t1']);
  });

  it('forces nothing on a first visit', () => {
    expect(applyRules(matched, [], {regression: true, unresolved: true})).toEqual([]);
  });

});

describe('applyQuotas', () => {

  it('caps the shortlist at the total', () => {
    const matched = [tip('a', '1'), tip('b', '2'), tip('c', '3'), tip('d', '4')];
    expect(applyQuotas(matched, [], {total: 2}).length).toBe(2);
  });

  it('caps each kind', () => {
    const matched = [tip('a', '1'), tip('b', '2'), praise('c', '3'), praise('d', '4')];
    const picked = applyQuotas(matched, [], {total: 4, tip: 1, praise: 1});
    expect(picked.map(i => i.id).sort()).toEqual(['a', 'c']);
  });

  // "At least one praise" is achieved by filling praise first rather than by a second kind of
  // limit: a coach who only ever hears tips stops listening.
  it('takes a praise before tips when the total is tight', () => {
    const matched = [tip('a', '1'), tip('b', '2'), tip('c', '3'), praise('p', '4')];
    expect(applyQuotas(matched, [], {total: 2}).map(i => i.id)).toContain('p');
  });

  it('lets a must-show past a full total', () => {
    const matched = [tip('a', '1'), tip('b', '2'), tip('c', '3')];
    const picked = applyQuotas(matched, ['c'], {total: 1});
    expect(picked.map(i => i.id)).toContain('c');
    expect(picked.length).toBe(2);
  });

  it('lets a must-show past a full kind cap', () => {
    const matched = [tip('a', '1'), tip('b', '2')];
    const picked = applyQuotas(matched, ['b'], {total: 5, tip: 1});
    expect(picked.map(i => i.id).sort()).toEqual(['a', 'b']);
  });

  // An author clearing a box removes a cap; reading blank as zero would silently mute a kind.
  it('treats a missing limit as no cap', () => {
    const matched = [tip('a', '1'), tip('b', '2'), tip('c', '3')];
    expect(applyQuotas(matched, [], {}).length).toBe(3);
  });

  it('never lists the same item twice', () => {
    const matched = [tip('a', '1'), praise('p', '2')];
    const picked = applyQuotas(matched, ['a', 'p'], {total: 1});
    expect(picked.map(i => i.id).sort()).toEqual(['a', 'p']);
  });

  // Praise is filled first, so on a good visit the tips lose every slot and the teacher is told
  // nothing to work on. `minTip` reserves one slot for a tip rather than raising the total.
  it('reserves a slot for a tip when minTip is on', () => {
    const matched = [praise('p1', '1'), praise('p2', '2'), praise('p3', '3'), tip('t', '4')];
    const picked = applyQuotas(matched, [], {total: 3}, {minTip: true});
    expect(picked.map(i => i.id)).toEqual(['p1', 'p2', 't']);
  });

  it('leaves the shortlist alone when minTip is off', () => {
    const matched = [praise('p1', '1'), praise('p2', '2'), praise('p3', '3'), tip('t', '4')];
    expect(applyQuotas(matched, [], {total: 3}).map(i => i.id)).toEqual(['p1', 'p2', 'p3']);
  });

  // Nothing to reserve for: holding a slot open for a tip that does not exist would hand the coach
  // two messages where three matched.
  it('reserves nothing when no tip matched', () => {
    const matched = [praise('p1', '1'), praise('p2', '2'), praise('p3', '3')];
    const picked = applyQuotas(matched, [], {total: 3}, {minTip: true});
    expect(picked.map(i => i.id)).toEqual(['p1', 'p2', 'p3']);
  });

  // An explicit cap of zero on tips is an author saying this form has none to give.
  it('reserves nothing when tips are capped at zero', () => {
    const matched = [praise('p1', '1'), praise('p2', '2'), praise('p3', '3'), tip('t', '4')];
    const picked = applyQuotas(matched, [], {total: 3, tip: 0}, {minTip: true});
    expect(picked.map(i => i.id)).toEqual(['p1', 'p2', 'p3']);
  });

  // A rule already forced a tip through, so the reserve has nothing left to do.
  it('reserves nothing when a must-show is already a tip', () => {
    const matched = [praise('p1', '1'), praise('p2', '2'), praise('p3', '3'), tip('t', '4')];
    const picked = applyQuotas(matched, ['t'], {total: 3}, {minTip: true});
    expect(picked.map(i => i.id)).toEqual(['t', 'p1', 'p2', 'p3']);
  });

});

describe('selectFeedback', () => {

  it('runs match, then rules, then quotas', () => {
    const items = [
      tip('stuck', 'grouping', "getValue('q1') === 'yes'"),
      tip('new1', 'pacing', "getValue('q1') === 'yes'"),
      tip('new2', 'questioning', "getValue('q1') === 'yes'"),
      tip('nomatch', 'other', "getValue('q1') === 'never'")
    ];
    const history = [visit('2026-08-01', [outcome('grouping', 'tip', true)])];
    const picked = selectFeedback({
      items, inputs: YES, percentile: null, history,
      rules: {unresolved: true}, limits: {total: 1}
    });
    // The unresolved topic is forced past a total of one; the unmatched item never appears.
    expect(picked.map(i => i.id)).toContain('stuck');
    expect(picked.map(i => i.id)).not.toContain('nomatch');
  });

});

/**
 * A praise a teacher has already been given twice running: held back, never dropped.
 */
describe('holdBack', () => {

  const settled = [
    visit('2026-08-15', [outcome('grouping', 'praise', true)]),
    visit('2026-08-01', [outcome('grouping', 'praise', true)])
  ];

  it('does nothing at all unless the rule is switched on', () => {
    expect(holdBack([praise('a', 'grouping')], settled, {})).toEqual([]);
  });

  it('holds a praise whose topic was praised on both of the last two visits', () => {
    expect(holdBack([praise('a', 'grouping')], settled, {settledPraise: true})).toEqual(['a']);
  });

  it('leaves a topic praised only once alone', () => {
    const once = [
      visit('2026-08-15', [outcome('grouping', 'praise', true)]),
      visit('2026-08-01', [outcome('grouping', 'tip', true)])
    ];
    expect(holdBack([praise('a', 'grouping')], once, {settledPraise: true})).toEqual([]);
  });

  // A praise proposed and skipped was never heard, so it cannot be one of the two the teacher has
  // already been given.
  it('does not count a praise the coach never got to', () => {
    const skipped = [
      visit('2026-08-15', [outcome('grouping', 'praise', false)]),
      visit('2026-08-01', [outcome('grouping', 'praise', true)])
    ];
    expect(holdBack([praise('a', 'grouping')], skipped, {settledPraise: true})).toEqual([]);
  });

  it('never holds a tip, however often the topic came up', () => {
    expect(holdBack([tip('a', 'grouping')], settled, {settledPraise: true})).toEqual([]);
  });

  it('holds nothing before there are two visits to judge by', () => {
    expect(holdBack([praise('a', 'grouping')], settled.slice(0, 1), {settledPraise: true}))
      .toEqual([]);
  });

});

describe('a settled praise in the shortlist', () => {

  const settled = [
    visit('2026-08-15', [outcome('grouping', 'praise', true)]),
    visit('2026-08-01', [outcome('grouping', 'praise', true)])
  ];
  const rules = {settledPraise: true};

  it('loses its slot to a topic the teacher has not heard about', () => {
    const items = [praise('old', 'grouping'), tip('fresh', 'pacing')];
    const picked = applyQuotas(items, [], {total: 1}, rules, holdBack(items, settled, rules));
    expect(picked.map(i => i.id)).toEqual(['fresh']);
  });

  // THE OWNER'S OWN CAVEAT: "of course if there's no other we can still show it".
  it('is still shown when it is the only thing there is to say', () => {
    const items = [praise('old', 'grouping')];
    const picked = applyQuotas(items, [], {total: 3}, rules, holdBack(items, settled, rules));
    expect(picked.map(i => i.id)).toEqual(['old']);
  });

  it('takes a slot the others left empty', () => {
    const items = [praise('old', 'grouping'), tip('fresh', 'pacing')];
    const picked = applyQuotas(items, [], {total: 3}, rules, holdBack(items, settled, rules));
    expect(picked.map(i => i.id)).toEqual(['fresh', 'old']);
  });

  // A fresh praise still comes before every tip -- holding one back must not cost the teacher the
  // praise that ordering exists to guarantee.
  it('does not disturb a praise on a topic that is not settled', () => {
    const items = [praise('old', 'grouping'), praise('new', 'display'), tip('fresh', 'pacing')];
    const picked = applyQuotas(items, [], {total: 2}, rules, holdBack(items, settled, rules));
    expect(picked.map(i => i.id)).toEqual(['new', 'fresh']);
  });

  it('goes through the whole pipeline', () => {
    const items = [
      praise('old', 'grouping', "getValue('q1') === 'yes'"),
      tip('fresh', 'pacing', "getValue('q1') === 'yes'")
    ];
    const picked = selectFeedback({
      items, inputs: YES, percentile: null, history: settled, rules, limits: {total: 1}
    });
    expect(picked.map(i => i.id)).toEqual(['fresh']);
  });

});

describe('trend', () => {

  const v = visit;

  it('is neutral on a first visit', () => {
    expect(trend([v('2026-08-01', [outcome('a', 'tip', true)])], 2).verdict).toBe('none');
  });

  it('is neutral when no topic was discussed in both visits', () => {
    const visits = [
      v('2026-08-01', [outcome('b', 'tip', true)]),
      v('2026-07-01', [outcome('a', 'tip', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('none');
  });

  it('reads tip then praise as improving', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'praise', true)]),
      v('2026-07-01', [outcome('a', 'tip', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('improving');
  });

  it('reads praise then tip as slipping', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'tip', true)]),
      v('2026-07-01', [outcome('a', 'praise', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('slipping');
  });

  it('reads tip then tip as stuck', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'tip', true)]),
      v('2026-07-01', [outcome('a', 'tip', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('stuck');
  });

  it('reads praise then praise as holding', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'praise', true)]),
      v('2026-07-01', [outcome('a', 'praise', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('holding');
  });

  // A topic proposed but never discussed says the coach ran out of time, not that the teacher
  // failed to improve.
  it('counts only topics that were discussed', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'tip', false)]),
      v('2026-07-01', [outcome('a', 'tip', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('none');
  });

  it('nets one slipped topic against four improved ones', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'praise', true), outcome('b', 'praise', true),
                       outcome('c', 'praise', true), outcome('d', 'praise', true),
                       outcome('e', 'tip', true)]),
      v('2026-07-01', [outcome('a', 'tip', true), outcome('b', 'tip', true),
                       outcome('c', 'tip', true), outcome('d', 'tip', true),
                       outcome('e', 'praise', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('improving');
  });

  // The window is config so a team can move to three later; nothing may hardcode two.
  it('honours a window of three, comparing oldest against newest', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'praise', true)]),
      v('2026-07-01', [outcome('a', 'praise', true)]),
      v('2026-06-01', [outcome('a', 'tip', true)])
    ];
    expect(trend(visits, 3).verdict).toBe('improving');
    // Over two visits the same history is only holding -- the improvement is outside the window.
    expect(trend(visits, 2).verdict).toBe('holding');
  });

  it('needs a topic in every visit of the window, not just the ends', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'praise', true)]),
      v('2026-07-01', [outcome('b', 'tip', true)]),
      v('2026-06-01', [outcome('a', 'tip', true)])
    ];
    expect(trend(visits, 3).verdict).toBe('none');
  });

  it('is neutral with fewer visits than the window', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'praise', true)]),
      v('2026-07-01', [outcome('a', 'tip', true)])
    ];
    expect(trend(visits, 3).verdict).toBe('none');
  });

  it('takes the most recent N when there are more', () => {
    const visits = [
      v('2026-08-01', [outcome('a', 'praise', true)]),
      v('2026-07-01', [outcome('a', 'tip', true)]),
      v('2026-06-01', [outcome('a', 'praise', true)])
    ];
    expect(trend(visits, 2).verdict).toBe('improving');
  });

});

describe('rollUpTrend', () => {

  it('is neutral when no teacher has a verdict', () => {
    expect(rollUpTrend([]).verdict).toBe('none');
    expect(rollUpTrend([<any>{verdict: 'none', delta: 0, anyTip: false}]).verdict).toBe('none');
  });

  it('nets the school the same way a teacher is netted', () => {
    const teachers = [
      <any>{verdict: 'improving', delta: 2, anyTip: false},
      <any>{verdict: 'slipping', delta: -1, anyTip: true}
    ];
    expect(rollUpTrend(teachers).verdict).toBe('improving');
  });

  it('is stuck when the school nets flat and someone is still on a tip', () => {
    const teachers = [
      <any>{verdict: 'improving', delta: 1, anyTip: false},
      <any>{verdict: 'slipping', delta: -1, anyTip: true}
    ];
    expect(rollUpTrend(teachers).verdict).toBe('stuck');
  });

});
