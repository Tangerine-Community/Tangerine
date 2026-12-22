/**
 * Pure selection of which feedback a coach is shown, and whether a teacher is improving.
 * Keep it free of Angular and the injector: that drags in the UserService / class-form.service import cycle.
 */

import { Feedback, FEEDBACK_ALL_PERCENTILES } from '../../class/feedback';
import { evaluateCondition, FeedbackInputs } from './feedback-condition';

/** What one feedback item's fate was on one visit. This is what the response doc records. */
export interface VisitOutcome {
  /** The `formItem` topic key, which praise and its tip counterpart share. */
  topic: string;
  /** 'praise' | 'tip' | whatever else the group tags with. */
  tag: string;
  /** Whether the coach actually raised it, as opposed to it merely being proposed. */
  discussed: boolean;
  comment?: string;
  /**
   * Which feedback item this was; optional (old records, deleted items). Topic and kind alone do not identify it.
   */
  itemId?: string;
}

/** One past visit to one teacher. Callers pass these NEWEST FIRST. */
export interface Visit {
  date: string;
  outcomes: Array<VisitOutcome>;
  /** The form the visit was recorded on, whose feedback file words its outcomes. */
  formId?: string;
  /** The response doc's id, so the visit being filled can be left out of its own history. */
  id?: string;
}

export type TrendVerdict = 'improving' | 'holding' | 'slipping' | 'stuck' | 'none';

export interface Trend {
  verdict: TrendVerdict;
  /** Net movement across the compared topics. Kept so a school can be netted from its teachers. */
  delta: number;
  /** Whether any compared topic is still a tip at the end of the window. */
  anyTip: boolean;
}

const PRAISE = 'praise';
const TIP = 'tip';

/** A cap left blank is no cap. Reading blank as zero would silently mute a whole kind. */
function capOf(limits: any, key: string): number {
  const raw = limits ? limits[key] : undefined;
  const parsed = parseInt(String(raw), 10);
  return isNaN(parsed) ? Infinity : parsed;
}

function hasBand(item: any): boolean {
  return item.percentile !== undefined && item.percentile !== null && item.percentile !== '';
}

/**
 * Stage 1: every item matching this response by condition, score band, or both (both must agree).
 * A null `percentile` (coach observation) is not zero: a band-only item matches nothing.
 */
export function matchItems(items: Array<Feedback>, inputs: FeedbackInputs, percentile: any): Array<Feedback> {
  return (items || []).filter(item => {
    const condition = String((<any>item).condition || '').trim();
    const banded = hasBand(item);
    if (!condition && !banded) { return false; }
    if (condition && !evaluateCondition(condition, inputs)) { return false; }
    if (banded) {
      if (percentile === null || percentile === undefined || percentile === '') { return false; }
      const band = String(item.percentile);
      // Both sides through String(): files store "4" where callers pass 4.
      if (band !== FEEDBACK_ALL_PERCENTILES && band !== String(percentile)) { return false; }
    }
    return true;
  });
}

/**
 * The history rules, keyed by the flag that switches each on; a new rule is one entry here plus an editor checkbox.
 * `regression` ignores `discussed` (praise became a tip); `unresolved` requires it (raised, still a tip).
 */
const RULES: {[flag: string]: (item: Feedback, lastVisit: Visit) => boolean} = {

  regression: (item, lastVisit) =>
    item.tag === TIP && lastVisit.outcomes.some(o => o.topic === item.formItem && o.tag === PRAISE),

  unresolved: (item, lastVisit) =>
    item.tag === TIP && lastVisit.outcomes.some(o => o.topic === item.formItem && o.tag === TIP && o.discussed)

};

/**
 * STAGE 2 -- the ids that must be shown whatever the quotas say.
 *
 * Only the most recent visit is consulted: these rules are about what changed since last time, and
 * a topic that was a tip a year ago is not news. A first visit forces nothing.
 */
export function applyRules(matched: Array<Feedback>, history: Array<Visit>, rules: any): Array<string> {
  const lastVisit = (history || [])[0];
  if (!lastVisit || !lastVisit.outcomes) { return []; }
  const active = Object.keys(RULES).filter(flag => rules && rules[flag]);
  if (!active.length) { return []; }
  return matched
    .filter(item => active.some(flag => RULES[flag](item, lastVisit)))
    .map(item => item.id);
}

/** How many visits running a praise has to have been given before it counts as settled. */
const SETTLED_RUN = 2;

/**
 * Stage 2b: praises already given on each of the last two visits are held back (sorted last), never dropped.
 * Only discussed praises count, and only praise is held; repeating tips are handled by `unresolved`.
 */
export function holdBack(matched: Array<Feedback>, history: Array<Visit>, rules: any): Array<string> {
  if (!rules || !rules.settledPraise) { return []; }
  const recent = (history || []).slice(0, SETTLED_RUN);
  if (recent.length < SETTLED_RUN) { return []; }
  return matched
    .filter(item => item.tag === PRAISE && item.formItem && recent.every(visit =>
      (visit.outcomes || []).some(o => o.topic === item.formItem && o.tag === PRAISE && o.discussed)))
    .map(item => item.id);
}

/**
 * Stage 3: the shortlist. Must-shows go first, exempt from the caps; praise fills before tips
 * (that is how "at least one praise" holds); a settled praise goes last of all.
 */
export function applyQuotas(
  matched: Array<Feedback>, mustShowIds: Array<string>, limits: any,
  rules?: any, holdBackIds?: Array<string>
): Array<Feedback> {
  const forced = (mustShowIds || []);
  const isForced = item => forced.indexOf(item.id) !== -1;
  const held = (holdBackIds || []);
  const isHeld = item => held.indexOf(item.id) !== -1;
  const picked = matched.filter(isForced);

  const total = capOf(limits, 'total');
  const perKind: {[tag: string]: number} = {};
  let taken = 0;

  const candidates = matched.filter(item => !isForced(item));
  const praiseFirst = candidates.filter(i => i.tag === PRAISE && !isHeld(i))
    .concat(candidates.filter(i => i.tag !== PRAISE))
    .concat(candidates.filter(i => i.tag === PRAISE && isHeld(i)));

  // With `minTip` on, hold one slot for a tip (the total is unchanged); skipped when no tip exists,
  // tips are capped at zero, or a rule already forced one through.
  const reserveForTip = !!(rules && rules.minTip)
    && capOf(limits, TIP) >= 1
    && !picked.some(item => item.tag === TIP)
    && candidates.some(item => item.tag === TIP);

  // The reserve is spent the moment a tip is actually taken. Holding the slot open past that point
  // would cost the last place to nobody -- which is what a settled praise, queued behind the tips,
  // would otherwise run into.
  let tipTaken = false;

  praiseFirst.forEach(item => {
    // The reserve is spent by holding praise one short, so the tip that follows still fits.
    const ceiling = reserveForTip && !tipTaken && item.tag === PRAISE ? total - 1 : total;
    if (taken >= ceiling) { return; }
    const tag = item.tag || '';
    const used = perKind[tag] || 0;
    if (used >= capOf(limits, tag)) { return; }
    perKind[tag] = used + 1;
    taken++;
    if (tag === TIP) { tipTaken = true; }
    picked.push(item);
  });

  return picked;
}

/** The whole pipeline: match, then rules, then quotas. */
export function selectFeedback(args: {
  items: Array<Feedback>,
  inputs: FeedbackInputs,
  percentile?: any,
  history?: Array<Visit>,
  rules?: any,
  limits?: any
}): Array<Feedback> {
  const matched = matchItems(args.items, args.inputs, args.percentile === undefined ? null : args.percentile);
  const mustShow = applyRules(matched, args.history || [], args.rules || {});
  const held = holdBack(matched, args.history || [], args.rules || {});
  return applyQuotas(matched, mustShow, args.limits || {}, args.rules || {}, held);
}

/** Every topic actually discussed on one visit, with the tag it carried. */
function discussedTopics(visit: Visit): {[topic: string]: string} {
  const map = {};
  ((visit && visit.outcomes) || []).forEach(o => {
    if (o && o.discussed) { map[o.topic] = o.tag; }
  });
  return map;
}

/** The shared collapse: one net number plus "is anything still a tip" becomes one verdict. */
function collapse(delta: number, anyTip: boolean, compared: number): Trend {
  if (!compared) { return {verdict: 'none', delta: 0, anyTip: false}; }
  if (delta > 0) { return {verdict: 'improving', delta, anyTip}; }
  if (delta < 0) { return {verdict: 'slipping', delta, anyTip}; }
  return {verdict: anyTip ? 'stuck' : 'holding', delta, anyTip};
}

/**
 * Whether a teacher is improving over the last `windowSize` visits: compares oldest against newest
 * for topics discussed in every visit of the window. Too few visits or no common topic is `none`.
 */
export function trend(visits: Array<Visit>, windowSize: number = 2): Trend {
  const size = Math.max(2, parseInt(String(windowSize), 10) || 2);
  const window = (visits || []).slice(0, size);
  if (window.length < size) { return {verdict: 'none', delta: 0, anyTip: false}; }

  const perVisit = window.map(discussedTopics);
  const shared = Object.keys(perVisit[0]).filter(topic => perVisit.every(v => v[topic] !== undefined));
  if (!shared.length) { return {verdict: 'none', delta: 0, anyTip: false}; }

  // Callers pass visits newest first, so index 0 is the newest and the last is the oldest.
  const newest = perVisit[0];
  const oldest = perVisit[perVisit.length - 1];
  let delta = 0;
  let anyTip = false;
  shared.forEach(topic => {
    delta += (newest[topic] === PRAISE ? 1 : 0) - (oldest[topic] === PRAISE ? 1 : 0);
    if (newest[topic] === TIP) { anyTip = true; }
  });
  return collapse(delta, anyTip, shared.length);
}

/**
 * A school's dot, netted from its teachers' the same way topics are. Teachers with no verdict are left out, not counted as flat.
 */
export function rollUpTrend(trends: Array<Trend>): Trend {
  const scored = (trends || []).filter(t => t && t.verdict !== 'none');
  const delta = scored.reduce((sum, t) => sum + t.delta, 0);
  const anyTip = scored.some(t => t.anyTip);
  return collapse(delta, anyTip, scored.length);
}
