/**
 * Reads tangy-form's scoring triplet (_score, _score_denominator, _score_percent) off a saved response.
 * Prefer _score_percent: _score may be a raw count or already a percent. A NaN or unusable denominator
 * on a declared section is read as 100; key on declared, not value (NaN becomes null in JSON).
 */

/**
 * What a declared-but-uncomputable denominator is assumed to be.
 *
 * 100, so an unscored raw number reads as a percentage directly. It matches what tangy-form already pins
 * the denominator to whenever it normalises (custom scoring, and every grid).
 */
export const ASSUMED_DENOMINATOR = 100;

/**
 * How many decimal places a percentage keeps (two is enough to tell scores apart and short to read).
 */
export const SCORE_DECIMALS = 2;

/**
 * Round a percentage to `SCORE_DECIMALS`, leaving anything that is not a finite number alone.
 *
 * `null` must survive as `null`: it means "not assessed", and rounding it to 0 would report a child who
 * was never tested as having scored nothing.
 */
export function roundScore(value: any): any {
  if (typeof value !== 'number' || !isFinite(value)) { return value; }
  const factor = Math.pow(10, SCORE_DECIMALS);
  // `Number()` after `toFixed` so the log carries a number, not a string, and so a whole result stays
  // whole: 70 must not become "70.00" in a CSV column that other systems parse.
  return Number((Math.round(value * factor) / factor).toFixed(SCORE_DECIMALS));
}

/** The three (four, with an explicit numerator) values one item's scoring section produced. */
export interface ScoreTriplet {
  score?: any;
  denominator?: any;
  percent?: any;
  numerator?: any;
  /**
   * Whether the item declared a `_score_denominator` input at all, whatever it holds.
   * Tells a scoring section with an unusable denominator from no scoring section (NaN saves as null).
   */
  denominatorDeclared?: boolean;
}

/** What the reporting engine says about a response, used only when the form scored nothing usable. */
export interface EngineScore {
  scorePercentageCorrect?: any;
  customScore?: any;
  score?: any;
  maxValueAnswer?: any;
}

/**
 * Is this a usable value? Blank, null, undefined and NaN are rejected (NaN would propagate silently).
 */
export function hasValue(value: any): boolean {
  if (value === undefined || value === null || value === '') { return false; }
  return !(typeof value === 'number' && isNaN(value));
}

/**
 * The scoring triplet for every item in a response, keyed by item id.
 * Patterns are `$`-anchored and mutually exclusive; denominator and numerator also accept a bare name.
 */
export function scoreTripletsByItem(doc: any): Record<string, ScoreTriplet> {
  const byItem: Record<string, ScoreTriplet> = {};
  for (const item of (doc && doc.items ? doc.items : [])) {
    const acc: ScoreTriplet = byItem[item.id] = byItem[item.id] || {};
    for (const input of (item && item.inputs ? item.inputs : [])) {
      const name = (input && typeof input.name === 'string') ? input.name : '';
      if (!name) { continue; }
      if (/_score_percent$/i.test(name)) { acc.percent = input.value; }
      else if (/_score_denominator$/i.test(name) || /(^|_)denominator$/i.test(name)) {
        acc.denominator = input.value;
        acc.denominatorDeclared = true;
      }
      else if (/_score$/i.test(name)) { acc.score = input.value; }
      else if (/(^|_)numerator$/i.test(name)) { acc.numerator = input.value; }
    }
  }
  return byItem;
}

/**
 * The raw obtained score for the log's `numerator` column: an explicit numerator wins, else `_score`.
 */
export function resolveNumerator(triplet: ScoreTriplet, engine: EngineScore = {}): any {
  if (hasValue(triplet.numerator)) { return triplet.numerator; }
  if (hasValue(triplet.score)) { return triplet.score; }
  return engine.score != null ? engine.score : null;
}

/**
 * The denominator for the log, falling back to what the engine believed the maximum was.
 *
 * Reports the same assumed 100 that `resolvePercentage` divides by, so the logged row is internally
 * consistent: a row reading 7% out of a blank denominator would be arithmetic nobody can check.
 */
export function resolveDenominator(triplet: ScoreTriplet, engine: EngineScore = {}): any {
  if (hasValue(triplet.denominator)) { return triplet.denominator; }
  if (hasValue(triplet.score) && triplet.denominatorDeclared) { return ASSUMED_DENOMINATOR; }
  return engine.maxValueAnswer != null ? engine.maxValueAnswer : '';
}

/**
 * The percentage: form's `_score_percent`, else `_score`/`_score_denominator`, else out of an assumed 100
 * when a denominator was declared but unusable, else the reporting engine (last: it scores unkeyed radios 0).
 * A denominator of 0 falls through; the result is rounded to SCORE_DECIMALS.
 */
export function resolvePercentage(triplet: ScoreTriplet, engine: EngineScore = {}): number | null {
  if (hasValue(triplet.percent)) { return roundScore(Number(triplet.percent)); }
  if (hasValue(triplet.score) && hasValue(triplet.denominator) && Number(triplet.denominator) !== 0) {
    return roundScore((Number(triplet.score) / Number(triplet.denominator)) * 100);
  }
  // A section that declared a denominator but could not compute one -- the number-input-with-no-`max`
  // case -- is read as out of 100 rather than thrown away. A zero denominator is NOT this: zero is a
  // computed answer, not a missing one, and dividing by it would invent a number either way.
  if (hasValue(triplet.score) && triplet.denominatorDeclared && !hasValue(triplet.denominator)) {
    // Returned as-is rather than as `(score / 100) * 100`: out of an assumed 100 the score IS the
    // percentage, and the round trip through the division is not free -- `(7 / 100) * 100` is
    // 7.000000000000001 in binary floating point, which would reach the log and the CSV looking like that.
    return roundScore(Number(triplet.score));
  }
  if (hasValue(engine.scorePercentageCorrect)) { return roundScore(Number(engine.scorePercentageCorrect)); }
  if (hasValue(engine.customScore)) { return roundScore(Number(engine.customScore)); }
  return null;
}

/**
 * The percentage for one saved item: the form's own triplet first, the engine's number otherwise.
 * The engine counts unrecognised inputs as points, so it is not trusted; its value (undefined included)
 * is returned unchanged when the item scored nothing, since report averages test for undefined.
 */
export function itemPercentage(item: any, enginePercent: any): any {
  if (!item || !item.id) { return enginePercent; }
  const triplet = scoreTripletsByItem({ items: [item] })[item.id] || {};
  const own = resolvePercentage(triplet, {});
  return own === null ? enginePercent : own;
}

/**
 * The behaviour score as a whole percent: the item's own score normalised to 100.
 * @param item the saved item that holds the scoring section
 * @returns 0-100, or null when the item has no scoring section
 */
export function behaviorPercentage(item: any): number | null {
  const percent = itemPercentage(item, null);
  return percent === null ? null : Math.round(percent);
}
