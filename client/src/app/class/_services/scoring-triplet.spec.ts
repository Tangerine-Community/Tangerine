/**
 * Scoring: the triplet tangy-form writes (`tangy-form-item.js` submit(), scoring-section) and the percent Teach reads from it.
 * Fixtures mirror what tangy-form really produces; a wrong percent is plausible-looking, so it must be pinned.
 * percent = round(score / denominator * 100); a grid short-circuits to the mean of grid percents.
 */
import {
  hasValue, scoreTripletsByItem, resolveNumerator, resolveDenominator, resolvePercentage,
  roundScore, SCORE_DECIMALS
} from './scoring-triplet';

/** A saved response carrying one item's scoring triplet, exactly as tangy-form appends it. */
const responseWith = (itemId: string, triplet: { score?: any, denominator?: any, percent?: any }) => ({
  _id: 'r1',
  items: [{
    id: itemId,
    inputs: [
      { name: 'q1', value: 'whatever the child answered' },
      { name: itemId + '_score', value: triplet.score },
      { name: itemId + '_score_denominator', value: triplet.denominator },
      { name: itemId + '_score_percent', value: triplet.percent }
    ]
  }]
});

/** What tangy-form writes, per input type. `percent` is round(score/denominator*100) unless noted. */
const TANGY_FORM_OUTPUT: Array<{
  label: string, score: any, denominator: any, percent: any, expected: number, note?: string
}> = [
  {
    label: 'number input WITH max (7 out of a max of 10)',
    score: 7, denominator: 10, percent: 70, expected: 70
  },
  {
    label: 'number input WITH max, scored full marks',
    score: 10, denominator: 10, percent: 100, expected: 100
  },
  {
    label: 'radio buttons, numeric option names (selected "1" of options 0/1)',
    // denominator is the HIGHEST option value, not the option count.
    score: 1, denominator: 1, percent: 100, expected: 100
  },
  {
    label: 'radio buttons, non-numeric option names (denominator falls back to the option COUNT)',
    score: 1, denominator: 3, percent: 33, expected: 33
  },
  {
    label: 'checkbox group, two of a possible four selected',
    score: 2, denominator: 4, percent: 50, expected: 50
  },
  {
    label: 'single tangy-checkbox, checked',
    score: 1, denominator: 1, percent: 100, expected: 100
  },
  {
    label: 'single tangy-checkbox, NOT checked',
    score: 0, denominator: 1, percent: 0, expected: 0
  },
  {
    label: 'tangy-timed grid (score is already the mean percent, denominator pinned to 100)',
    score: 67, denominator: 100, percent: 67, expected: 67
  },
  {
    label: 'tangy-untimed-grid (same rule as the timed grid)',
    score: 33, denominator: 100, percent: 33, expected: 33
  },
  {
    label: 'two grids in one section, averaged (100 and 0 -> 50)',
    score: 50, denominator: 100, percent: 50, expected: 50
  },
  {
    label: 'custom-scoring-logic (the custom score IS the percent, denominator pinned to 100)',
    score: 88, denominator: 100, percent: 88, expected: 88
  }
];

describe('scoring triplet -- every default input type tangy-form scores', () => {
  TANGY_FORM_OUTPUT.forEach(c => {
    it(c.label + ' -> ' + c.expected + '%', () => {
      const doc = responseWith('item-1', c);
      const triplet = scoreTripletsByItem(doc)['item-1'];
      expect(triplet.score).toBe(c.score);
      expect(triplet.denominator).toBe(c.denominator);
      expect(resolvePercentage(triplet, {})).toBe(c.expected);
    });
  });

  it('reads the same answer when the form wrote NO percent, by recomputing from score/denominator', () => {
    // The half of the rule that proves the scale matters: 7 alone is not 7%.
    TANGY_FORM_OUTPUT.forEach(c => {
      const triplet = scoreTripletsByItem(responseWith('item-1', { score: c.score, denominator: c.denominator }))['item-1'];
      const recomputed = resolvePercentage(triplet, {});
      // Recomputed is unrounded where tangy-form rounded, so compare to within one whole percent.
      expect(Math.abs((recomputed as number) - c.expected)).toBeLessThan(1.5);
    });
  });
});

describe('a number input with NO max -- denominator assumed to be 100', () => {
  // tangy-form computes the denominator as `parseInt(input.max)`. With no `max` attribute that is NaN, so
  // the denominator sum is NaN and the percent is NaN with it. That NaN used to go straight into the eval
  // log and out to every report and dot. The score is now read as out of 100 instead of being discarded.
  const NAN_TRIPLET = { score: 7, denominator: NaN, percent: NaN };
  // The SAME record after a save: NaN does not survive JSON, so it reads back as null.
  const SAVED_TRIPLET = { score: 7, denominator: null, percent: null };

  it('is exactly what tangy-form produces: parseInt(undefined) is NaN', () => {
    expect(parseInt(undefined as any, 10)).toBeNaN();
    expect(0 + parseInt(undefined as any, 10)).toBeNaN();
  });

  it('never reports NaN as a percentage', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', NAN_TRIPLET))['item-1'];
    expect(resolvePercentage(triplet, {})).not.toBeNaN();
  });

  it('reads the raw score as a percentage: 7 with no max is 7%', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', NAN_TRIPLET))['item-1'];
    expect(resolvePercentage(triplet, {})).toBe(7);
  });

  it('gives the SAME answer once the record has been saved and NaN became null', () => {
    // The reason the rule keys on the input being DECLARED and not on its value. Keying on the value
    // would assume 100 on the collecting device and something else everywhere the record was pulled.
    const inMemory = scoreTripletsByItem(responseWith('item-1', NAN_TRIPLET))['item-1'];
    const afterSave = scoreTripletsByItem(responseWith('item-1', SAVED_TRIPLET))['item-1'];
    expect(resolvePercentage(afterSave, {})).toBe(resolvePercentage(inMemory, {}));
    expect(resolvePercentage(afterSave, {})).toBe(7);
  });

  it('survives an actual JSON round trip, not just a hand-written null', () => {
    const doc = JSON.parse(JSON.stringify(responseWith('item-1', NAN_TRIPLET)));
    expect(resolvePercentage(scoreTripletsByItem(doc)['item-1'], {})).toBe(7);
  });

  it('is EXACT -- not 7.000000000000001 from a needless round trip through the division', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', NAN_TRIPLET))['item-1'];
    const pct = resolvePercentage(triplet, {}) as number;
    expect(pct).toBe(7);
    expect(String(pct)).toBe('7');
  });

  it('reports the assumed 100 as the denominator too, so the logged row adds up', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', NAN_TRIPLET))['item-1'];
    expect(resolveDenominator(triplet)).toBe(100);
    expect(resolveNumerator(triplet)).toBe(7);
  });

  it('prefers the assumption over the engine, because the child DID score something', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', NAN_TRIPLET))['item-1'];
    expect(resolvePercentage(triplet, { scorePercentageCorrect: 70 })).toBe(7);
  });

  it('keeps a full-marks unscored number sensible: 100 with no max is 100%', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', { score: 100, denominator: NaN, percent: NaN }))['item-1'];
    expect(resolvePercentage(triplet, {})).toBe(100);
  });

  it('assumes NOTHING when no denominator was declared at all -- no scoring section', () => {
    // The guard on the whole rule: a form that never scored itself must not be handed an invented
    // denominator. It falls to the engine, and to null when the engine has nothing.
    const doc = { _id: 'r', items: [{ id: 'item-1', inputs: [{ name: 'item-1_score', value: 7 }] }] };
    const triplet = scoreTripletsByItem(doc)['item-1'];
    expect(triplet.denominatorDeclared).toBeUndefined();
    expect(resolvePercentage(triplet, { scorePercentageCorrect: 70 })).toBe(70);
    expect(resolvePercentage(triplet, {})).toBeNull();
  });

  it('assumes nothing when there is no score to scale either', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', { score: NaN, denominator: NaN, percent: NaN }))['item-1'];
    expect(resolveNumerator(triplet)).toBeNull();
    expect(resolvePercentage(triplet, {})).toBeNull();
  });
});

describe('hasValue', () => {
  it('accepts a real zero -- a child who scored nothing scored nothing', () => {
    // The one value most easily lost to a falsy check, and losing it turns a zero into "not assessed".
    expect(hasValue(0)).toBe(true);
    expect(hasValue('0')).toBe(true);
  });

  it('rejects what the form never wrote', () => {
    expect(hasValue(undefined)).toBe(false);
    expect(hasValue(null)).toBe(false);
    expect(hasValue('')).toBe(false);
  });

  it('rejects NaN, which is what the form writes when it cannot score itself', () => {
    expect(hasValue(NaN)).toBe(false);
  });
});

describe('the preference order', () => {
  it('takes the form percent over recomputing, because the form already knew the scale', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', { score: 7, denominator: 10, percent: 70 }))['item-1'];
    expect(resolvePercentage(triplet, { scorePercentageCorrect: 0 })).toBe(70);
  });

  it('recomputes from score/denominator when the form wrote no percent', () => {
    const triplet = scoreTripletsByItem(responseWith('item-1', { score: 7, denominator: 10 }))['item-1'];
    expect(resolvePercentage(triplet, { scorePercentageCorrect: 0 })).toBe(70);
  });

  it('NEVER lets the engine zero win over a form score -- this was the SEF grids bug', () => {
    // The group declares no answer keys, so the engine graded radio items 0 while the form had them right.
    // An engine zero is indistinguishable from a real zero, which is why the form is asked first.
    const triplet = scoreTripletsByItem(responseWith('item-1', { score: 1, denominator: 1, percent: 100 }))['item-1'];
    expect(resolvePercentage(triplet, { scorePercentageCorrect: 0 })).toBe(100);
  });

  it('uses the engine only when the form scored nothing', () => {
    const triplet = scoreTripletsByItem({ _id: 'r', items: [{ id: 'item-1', inputs: [{ name: 'q1', value: 'x' }] }] })['item-1'];
    expect(resolvePercentage(triplet, { scorePercentageCorrect: 42 })).toBe(42);
  });

  it('prefers scorePercentageCorrect over customScore', () => {
    expect(resolvePercentage({}, { scorePercentageCorrect: 42, customScore: 99 })).toBe(42);
  });

  it('accepts a genuine engine zero when that is all there is', () => {
    expect(resolvePercentage({}, { scorePercentageCorrect: 0 })).toBe(0);
  });

  it('refuses to divide by a zero denominator, and does NOT assume 100 for it', () => {
    // Zero is a computed answer, not a missing one, so the assumed-100 rule must not swallow it.
    const triplet = scoreTripletsByItem(responseWith('item-1', { score: 5, denominator: 0 }))['item-1'];
    expect(triplet.denominatorDeclared).toBe(true);
    expect(resolvePercentage(triplet, { scorePercentageCorrect: 12 })).toBe(12);
    expect(resolvePercentage(triplet, {})).toBeNull();
  });
});

describe('suffix matching is order-independent', () => {
  // The claim the old comment made -- that `_score_percent` had to be tested before the bare `_score` --
  // was false, and asserting it here stops the wrong invariant being "restored" later. Every pattern is
  // anchored, so the names cannot collide.
  it('the bare _score pattern does not match the percent or denominator names', () => {
    expect(/_score$/i.test('item1_score_percent')).toBe(false);
    expect(/_score$/i.test('item1_score_denominator')).toBe(false);
    expect(/_score$/i.test('item1_score')).toBe(true);
  });

  it('reads the triplet correctly whatever order the inputs sit in', () => {
    const forward = {
      _id: 'r', items: [{ id: 'i', inputs: [
        { name: 'i_score', value: 7 },
        { name: 'i_score_denominator', value: 10 },
        { name: 'i_score_percent', value: 70 }
      ] }]
    };
    const reversed = {
      _id: 'r', items: [{ id: 'i', inputs: [
        { name: 'i_score_percent', value: 70 },
        { name: 'i_score_denominator', value: 10 },
        { name: 'i_score', value: 7 }
      ] }]
    };
    const expected = { score: 7, denominator: 10, percent: 70, denominatorDeclared: true };
    expect(scoreTripletsByItem(forward)['i']).toEqual(expected);
    expect(scoreTripletsByItem(reversed)['i']).toEqual(expected);
  });

  it('accepts a bare `denominator` / `numerator` a form declared itself', () => {
    const doc = {
      _id: 'r', items: [{ id: 'i', inputs: [
        { name: 'numerator', value: 3 },
        { name: 'denominator', value: 4 }
      ] }]
    };
    const triplet = scoreTripletsByItem(doc)['i'];
    expect(resolveNumerator(triplet)).toBe(3);
    expect(resolveDenominator(triplet)).toBe(4);
    expect(resolvePercentage(triplet, {})).toBeNull();   // no score, so nothing to divide
  });
});

describe('numerator and denominator columns', () => {
  it('an explicit numerator wins, but _score IS the obtained score otherwise', () => {
    expect(resolveNumerator({ numerator: 3, score: 9 })).toBe(3);
    expect(resolveNumerator({ score: 9 })).toBe(9);
  });

  it('keeps a zero score rather than reporting nothing', () => {
    expect(resolveNumerator({ score: 0 })).toBe(0);
    expect(resolveDenominator({ denominator: 0 })).toBe(0);
  });

  it('falls back to the engine when the form wrote neither', () => {
    expect(resolveNumerator({}, { score: 5 })).toBe(5);
    expect(resolveDenominator({}, { maxValueAnswer: 20 })).toBe(20);
  });
});

describe('malformed responses do not throw', () => {
  it('survives no items, no inputs and unnamed inputs', () => {
    expect(scoreTripletsByItem({})).toEqual({});
    expect(scoreTripletsByItem({ items: [] })).toEqual({});
    expect(scoreTripletsByItem({ items: [{ id: 'i' }] })['i']).toEqual({});
    expect(scoreTripletsByItem({ items: [{ id: 'i', inputs: [{ value: 1 }] }] })['i']).toEqual({});
  });
});

describe('percentages are rounded to ' + SCORE_DECIMALS + ' decimals', () => {
  // A division rarely lands whole, and the full binary expansion used to travel into the eval log, the
  // CSV export and the gradebook. Two places distinguishes any score a form can produce.
  it('one of three is 33.33, not 33.33333333333333', () => {
    const triplet = scoreTripletsByItem(responseWith('i', { score: 1, denominator: 3 }))['i'];
    expect(resolvePercentage(triplet, {})).toBe(33.33);
  });

  it('two of three rounds UP to 66.67', () => {
    const triplet = scoreTripletsByItem(responseWith('i', { score: 2, denominator: 3 }))['i'];
    expect(resolvePercentage(triplet, {})).toBe(66.67);
  });

  it('one of seven is 14.29', () => {
    const triplet = scoreTripletsByItem(responseWith('i', { score: 1, denominator: 7 }))['i'];
    expect(resolvePercentage(triplet, {})).toBe(14.29);
  });

  it('rounds the engine fallback too, not only the form', () => {
    expect(resolvePercentage({}, { scorePercentageCorrect: 33.333333 })).toBe(33.33);
    expect(resolvePercentage({}, { customScore: 66.666666 })).toBe(66.67);
  });

  it('rounds a form-supplied percent that arrived long', () => {
    const triplet = scoreTripletsByItem(responseWith('i', { score: 1, denominator: 3, percent: 33.333333 }))['i'];
    expect(resolvePercentage(triplet, {})).toBe(33.33);
  });

  it('leaves a whole percentage whole -- 70, never "70.00"', () => {
    // It goes into a CSV column other systems parse, so the type and the shape both matter.
    const triplet = scoreTripletsByItem(responseWith('i', { score: 7, denominator: 10 }))['i'];
    const pct = resolvePercentage(triplet, {});
    expect(pct).toBe(70);
    expect(String(pct)).toBe('70');
    expect(typeof pct).toBe('number');
  });

  it('keeps 0 and 100 exact', () => {
    expect(resolvePercentage(scoreTripletsByItem(responseWith('i', { score: 0, denominator: 1 }))['i'], {})).toBe(0);
    expect(resolvePercentage(scoreTripletsByItem(responseWith('i', { score: 1, denominator: 1 }))['i'], {})).toBe(100);
  });
});

describe('roundScore', () => {
  it('rounds to ' + SCORE_DECIMALS + ' decimals', () => {
    expect(roundScore(33.333333)).toBe(33.33);
    expect(roundScore(66.666666)).toBe(66.67);
    expect(roundScore(7.000000000000001)).toBe(7);
  });

  it('leaves null alone -- null means NOT ASSESSED, and 0 would mean scored nothing', () => {
    expect(roundScore(null)).toBeNull();
    expect(roundScore(undefined)).toBeUndefined();
  });

  it('leaves non-finite values alone rather than inventing a number', () => {
    expect(roundScore(NaN)).toBeNaN();
    expect(roundScore(Infinity)).toBe(Infinity);
  });

  it('passes a string through untouched -- it does not coerce what it was not given', () => {
    expect(roundScore('33.333333')).toBe('33.333333');
  });
});
