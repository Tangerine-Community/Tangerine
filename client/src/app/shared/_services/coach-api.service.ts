import { isArchived } from './is-archived';
import { Injectable } from '@angular/core';
import { UserService } from './user.service';
import { AppConfigService } from './app-config.service';
import { FeedbackService } from './feedback.service';
import { TangyFormService } from '../../tangy-forms/tangy-form.service';
import { Feedback } from '../../class/feedback';
import { inputsFrom } from './feedback-condition';
import {
  selectFeedback, matchItems, trend, rollUpTrend, Visit, VisitOutcome, Trend, TrendVerdict
} from './feedback-selection';
import { summarise, CoachReport, ReportVisit, DEFAULT_STALE_DAYS } from './coach-report';
import { isUnlistedForm } from '../../tangy-forms/form-listing';

/**
 * CoachApiService: the public coach contract, exposed to custom apps as `window.T.coach`.
 * I/O only (decisions live in `feedback-selection.ts`); never touch the class module or `_design/tangy-class`.
 * Not a security boundary: access control lives in the sync scope, so do not add checks here.
 */

/** A school as the Home screen lists it. */
export interface CoachSchool {
  id: string;
  label: string;
  teacherCount: number;
  /** How many visits this school holds -- what tells a first visit from a school with no verdict. */
  visitCount: number;
  lastVisit: string;
  /**
   * The level above this school (usually a district) as the record names it; empty when none recorded.
   */
  parentLabel: string;
  trend: Trend;
  /**
   * Recovered from the response itself, not matched against the location list (older records
   * name a level the list no longer has). Shown in its own section: no lookup, trend or filtering.
   */
  fromRecord?: boolean;
  /** The level name the record itself used, so the section can say what it is showing. */
  levelName?: string;
}

/**
 * Which named levels of the group's location list mean school and teacher, and what is above them.
 *
 * Taken from the end of `locationsLevels`, not by name. `parent` is `''` for a list too short.
 */
export interface CoachLevels {
  school: string;
  teacher: string;
  parent: string;
}

/** A teacher as the school screen lists them. */
export interface CoachTeacher {
  id: string;
  label: string;
  schoolId: string;
  lastVisit: string;
  visitCount: number;
  trend: Trend;
}

/** One thing said, or offered and not said, about one topic on one visit. */
export interface CoachTopicStep {
  date: string;
  /** The visit's document id. Two visits can share a date, so the date alone cannot key a cell. */
  visitId: string;
  tag: string;
  /** False means it was proposed and the coach did not get to it. Shown, but never counted. */
  discussed: boolean;
  /** The authored message, when the visit recorded which item it was. Empty when it cannot. */
  message: string;
  /** What the coach wrote at the time. Never authored content -- never rendered as HTML. */
  comment: string;
}

/** One topic's whole line on the teacher record, oldest step first. */
export interface CoachTopicLine {
  topic: string;
  steps: Array<CoachTopicStep>;
  /** How often the kind changed across the DISCUSSED steps. Drives the order. */
  flips: number;
  stillTip: boolean;
  /** Where the topic stands now, from its last two DISCUSSED steps. Empty when none was discussed. */
  status: TopicStatus;
  /** Visits in a row, newest back, that offered a tip on this topic. Read when `status` is stuck. */
  stuckFor: number;
  /** The latest discussed tip's authored nudge, when the topic is stuck or slipped; else empty. */
  nudge: string;
}

/** A topic's row label on the teacher record: a change, or stuck after two discussed tips in a row. */
export type TopicStatus = SlotChange | 'stuck';
const STATUS_ORDER: Array<TopicStatus> = ['stuck', 'slipped', 'stillTip', 'improved', 'steady', ''];

/** Last visit's kind against today's, for a topic discussed last time. Empty for anything new. */
export type SlotChange = 'improved' | 'steady' | 'slipped' | 'stillTip' | '';

/** One message box on the feedback page, ready to paint. */
export interface SummarySlot {
  slot: number;
  id: string;
  topic: string;
  tag: string;
  message: string;
  /** The latest comment the coach left on this topic. Typed, not authored -- never rendered as HTML. */
  previousComment: string;
  /** Discussed on the LAST visit, so it opens the page under "Follow up from last visit". */
  followUp: boolean;
  /** The kind it carried last visit, and that visit's date. Empty unless `followUp`. */
  previousTag: string;
  previousDate: string;
  change: SlotChange;
  /** The item's authored nudge when the topic was a tip again or slipped (`stillTip`/`slipped`); else empty. */
  nudge: string;
}

/** The default trend window. Overridden per form by the feedback file's `trendWindow`. */
const DEFAULT_TREND_WINDOW = 2;

/** How long one read of the visit list answers repeat questions. Long enough for one screen. */
const VISITS_REUSE_MS = 2000;

/** The input-name convention Phase 6's summary item writes, and this service reads back. */
const OUTCOME_PREFIX = 'feedback_';
/** What tangy-form stores in an input's `type` when the author asked for a date or a time. */
const DATE_INPUT_TYPES = ['date', 'datetime-local', 'month', 'time', 'week'];

// A form no coach list shows: a platform form (`form-listing.ts` PLATFORM_FORMS) or `listed: false`.
// An archived form is not unlisted: its records stay listed, it only cannot be started.

/** Last visit's kind against today's: the four cells the follow-up card names. */
function changeOf(before: string, now: string): SlotChange {
  if (before === 'tip') { return now === 'praise' ? 'improved' : now === 'tip' ? 'stillTip' : ''; }
  if (before === 'praise') { return now === 'praise' ? 'steady' : now === 'tip' ? 'slipped' : ''; }
  return '';
}

/**
 * A feedback file's numbered topics as a lookup from any name a record may carry to its topic.
 * An unclaimed formItem maps to nothing (retired); null when the file numbers no topics.
 */
function topicIndexOf(topics: any): {[name: string]: string} {
  if (!Array.isArray(topics) || !topics.length) { return null; }
  const index = {};
  topics.forEach(entry => {
    if (!entry || !entry.topic) { return; }
    index[entry.topic] = entry.topic;
    (entry.formItems || []).forEach(formItem => { index[formItem] = entry.topic; });
  });
  return index;
}

/** The form a response was recorded on. */
function formOf(doc: any): string {
  return (doc && doc.form && doc.form.id) || '';
}

/**
 * Whatever a document dates itself with, as a parseable string. An unsynced response's only stamp
 * is `tangerineModifiedOn`, an epoch number that `Date.parse` cannot read; a string that already
 * parses is returned untouched.
 */
function asDateString(stamp: any): string {
  if (stamp === null || stamp === undefined || stamp === '') { return ''; }
  if (typeof stamp === 'string' && !isNaN(Date.parse(stamp))) { return stamp; }
  const epoch = Number(stamp);
  return isNaN(epoch) ? String(stamp) : new Date(epoch).toISOString();
}

/**
 * A visit's date as something orderable.
 *
 * Zero for anything unreadable, which sorts it oldest: a record nobody can date should never
 * displace a dated one at the top of a list the pre-visit brief reads the first row of.
 */
function dateKey(value: string): number {
  const at = Date.parse(value);
  return isNaN(at) ? 0 : at;
}

@Injectable({providedIn: 'root'})
export class CoachApiService {

  readonly version = 1;

  private levelsPromise: Promise<CoachLevels> = null;
  private visitsPromise: Promise<Array<any>> = null;
  /** When the cached list finished reading; 0 while a read is still in flight. */
  private visitsReadAt = 0;
  private watching = false;
  /** Per form: the numbered topics' lookup and order, from its feedback file. Absent = unnumbered. */
  private topicIndexes: {[formId: string]: {[name: string]: string}} = {};
  private topicOrders: {[formId: string]: Array<string>} = {};

  constructor(
    private userService: UserService,
    private appConfigService: AppConfigService,
    private feedbackService: FeedbackService,
    private tangyFormService: TangyFormService
  ) {}

  /**
   * Which level of the location list is a school and which is a teacher: the teacher is the last
   * level and the school the one above it.
   */
  async levels(): Promise<CoachLevels> {
    if (!this.levelsPromise) {
      this.levelsPromise = this.appConfigService.getLocationList()
        .then(list => {
          const levels = (list && list.locationsLevels) || [];
          return {
            teacher: levels[levels.length - 1] || '',
            school: levels[levels.length - 2] || levels[levels.length - 1] || '',
            // One above the school, and only if the list really has one. A two-level list would
            // otherwise fold the school itself back in as its own parent.
            parent: levels.length > 2 ? (levels[levels.length - 3] || '') : ''
          };
        })
        .catch(() => { this.levelsPromise = null; return {school: '', teacher: '', parent: ''}; });
    }
    return this.levelsPromise;
  }

  /**
   * Every response for a form that carries feedback, newest first.
   *
   * Only forms with feedback count as visits. The promise is cached so concurrent asks cause one
   * read; a rejection drops the cache.
   */
  private async visitDocs(): Promise<Array<any>> {
    // - THE CHANGE FEED IS NOT ENOUGH ON ITS OWN. On a fresh device Home asked before the first
    // sync had delivered anything; the sync then wrote the observations and the feed below never
    // fired for them, so Home and Reports read an empty list until the app was killed (2026-09-25).
    // A read older than a moment is therefore re-done no matter what the feed said: the memo is
    // for one screen asking several questions at once, not for remembering across screens.
    // ponytail: a fixed reuse window, not a proven cause for the silent feed -- find that if the
    // re-reads ever cost too much on a big device.
    if (this.visitsPromise && this.visitsReadAt && Date.now() - this.visitsReadAt > VISITS_REUSE_MS) {
      this.visitsPromise = null;
    }
    if (!this.visitsPromise) {
      this.visitsReadAt = 0;
      this.visitsPromise = this.loadVisitDocs()
        .then(docs => { this.visitsReadAt = Date.now(); return docs; })
        .catch(e => { this.visitsPromise = null; throw e; });
    }
    return this.visitsPromise;
  }

  /**
   * Drop the cached list the moment the database changes. The service instance survives route
   * changes, so without this the cache outlives the visit just saved or synced.
   */
  private watchForChanges(db: any): void {
    if (this.watching || !db || typeof db.changes !== 'function') { return; }
    this.watching = true;
    try {
      // `since: 'now'` -- the backlog is already in the list we just read; only what happens next
      // can make it stale.
      const feed = db.changes({since: 'now', live: true});
      if (feed && typeof feed.on === 'function') {
        // Cheap: the next read re-queries. A sync burst that fires this a hundred times still
        // costs one read, because nobody is asking in between.
        feed.on('change', () => { this.visitsPromise = null; });
      }
    } catch (e) {
      // A device that cannot watch still works; it just keeps the old cache until the app is
      // re-entered. Never let this take a screen down.
      this.watching = false;
    }
  }

  /**
   * Every live response for one form: the view name and archive rule live here only.
   * Use `_design/tangy-form` (core); `tangy-class` is absent on a coach group.
   */
  private async responsesOf(db: any, formId: string): Promise<Array<any>> {
    const res = await db.query('tangy-form/responsesByFormId', {key: formId, include_docs: true});
    return (res.rows || []).map(row => row.doc).filter(doc => doc && !isArchived(doc));
  }

  private async loadVisitDocs(): Promise<Array<any>> {
    const forms = await this.feedbackService.getFormList();
    const withFeedback = [];
    for (const form of (forms || [])) {
      // The platform forms will never carry feedback, and probing them only produces a 404 per
      // form in the network log for a question already answered. An unlisted form is in no list.
      if (isUnlistedForm(form)) { continue; }
      const items = await this.feedbackService.getFeedbackItems(form.id);
      if (items && items.length) { withFeedback.push(form.id); }
    }
    if (!withFeedback.length) { return []; }
    // Before any visit is read, because `outcomesOf` is synchronous and maps through these.
    for (const formId of withFeedback) { await this.loadTopics(formId); }
    const db = <any>await this.userService.getUserDatabase();
    this.watchForChanges(db);
    let docs = [];
    for (const formId of withFeedback) {
      docs = docs.concat(await this.responsesOf(db, formId));
    }
    // The one order every screen reads: by parsed visit date (computed once per doc), not stamp text,
    // since date answers and device stamps differ in shape.
    return docs
      .map(doc => ({doc, date: this.visitDate(doc)}))
      .sort((a, b) => (dateKey(b.date) - dateKey(a.date)) || b.date.localeCompare(a.date))
      .map(entry => entry.doc);
  }

  private visitDate(doc: any): string {
    // When the visit happened, not when it was typed up: the form's own date answer beats the save-time fallbacks.
    const asked = this.answeredDate(doc);
    // `startUnixtime` is what tangy-form itself writes when a response is started, and it is the
    // last stamp standing on a device that has never been online.
    return asDateString(asked || doc.collectedAtDatetime || doc.tangerineModifiedOn
      || doc.startDatetime || doc.startUnixtime);
  }

  /**
   * When the record was made, ignoring the coach's date answer. Only the records list reads it;
   * every other coach screen uses `visitDate`.
   */
  private savedAt(doc: any): string {
    return asDateString(doc.collectedAtDatetime || doc.tangerineModifiedOn
      || doc.startDatetime || doc.startUnixtime);
  }

  /**
   * The first date or time answer in the response, found by input type not name; empty when the
   * form has none (the caller falls back to save-time stamps).
   */
  private answeredDate(doc: any): string {
    const inputs = inputsFrom(doc);
    const names = Object.keys(inputs);
    for (const name of names) {
      const input: any = inputs[name];
      if (DATE_INPUT_TYPES.indexOf(String(input && input.type)) === -1) { continue; }
      // A time is not a date: `time` answers like '08:30' are skipped; only a parseable date counts.
      if (input.value && !isNaN(Date.parse(String(input.value)))) { return String(input.value); }
    }
    return '';
  }

  /** Read one form's numbered topics into the per-form lookups. Returns the file it read. */
  private async loadTopics(formId: string): Promise<any> {
    const file = await this.feedbackService.getFeedbackFile(formId);
    const topics = file && file.settings && file.settings.topics;
    const index = topicIndexOf(topics);
    if (index) {
      this.topicIndexes[formId] = index;
      this.topicOrders[formId] = topics.map(entry => entry && entry.topic).filter(topic => !!topic);
    }
    return file;
  }

  /** A saved or authored topic name as its numbered topic; '' when retired. Unchanged when unnumbered. */
  private topicOf(formId: string, name: string): string {
    const index = this.topicIndexes[formId];
    return index ? (index[name] || '') : name;
  }

  /**
   * The topic order for a form, or for whichever form numbers its topics when none is named.
   *
   * ponytail: the first numbered form wins when none is named; the English and Swahili files share
   * one list. Give each its own order only if two forms with different topics ever share a screen.
   */
  private topicOrder(formId?: string): Array<string> {
    if (formId) { return this.topicOrders[formId] || []; }
    const first = Object.keys(this.topicOrders)[0];
    return first ? this.topicOrders[first] : [];
  }

  /** A file's items with `formItem` read as its numbered topic, retired ones left out. Copies. */
  private itemsByTopic(formId: string, items: Array<Feedback>): Array<Feedback> {
    if (!this.topicIndexes[formId]) { return items || []; }
    return (items || [])
      .map(item => <Feedback>Object.assign({}, item, {formItem: this.topicOf(formId, item.formItem)}))
      .filter(item => !!item.formItem);
  }

  /** Clear the cached reads. Call after a response is saved so the screens see it. */
  reset() {
    this.visitsPromise = null;
  }

  /**
   * What was proposed and discussed on one visit, read from flat `feedback_N_*` inputs so the CSV
   * export has readable columns. `discussed: false` is recorded, not omitted.
   */
  outcomesOf(doc: any): Array<VisitOutcome> {
    const outcomes = this.savedOutcomesOf(doc);
    // A numbered form shows a visit's messages by topic number; the stable sort keeps saved order within one.
    const order = this.topicOrder(formOf(doc));
    if (!order.length) { return outcomes; }
    return outcomes
      .map((outcome, at) => ({outcome, at, rank: order.indexOf(outcome.topic)}))
      .sort((a, b) => (a.rank - b.rank) || (a.at - b.at))
      .map(entry => entry.outcome);
  }

  private savedOutcomesOf(doc: any): Array<VisitOutcome> {
    const inputs = inputsFrom(doc);
    const bySlot: {[slot: string]: any} = {};
    Object.keys(inputs).forEach(name => {
      if (name.indexOf(OUTCOME_PREFIX) !== 0) { return; }
      const rest = name.substring(OUTCOME_PREFIX.length);
      const split = rest.indexOf('_');
      if (split < 1) { return; }
      const slot = rest.substring(0, split);
      const field = rest.substring(split + 1);
      bySlot[slot] = bySlot[slot] || {};
      bySlot[slot][field] = inputs[name].value;
    });
    return Object.keys(bySlot)
      .sort((a, b) => Number(a) - Number(b))
      .map(slot => bySlot[slot])
      // A retired topic maps to '' and goes the same way as a slot that recorded none.
      .filter(row => !!row.topic && !!this.topicOf(formOf(doc), String(row.topic)))
      .map(row => (<VisitOutcome>{
        topic: this.topicOf(formOf(doc), String(row.topic)),
        tag: String(row.tag || ''),
        // A checkbox stores 'on'; anything falsy, or the string 'false', is not discussed.
        discussed: row.discussed === true || row.discussed === 'on' || row.discussed === 'true',
        comment: row.comment ? String(row.comment) : '',
        // Absent on anything recorded before the summary began storing it.
        itemId: row.id ? String(row.id) : ''
      }));
  }

  /**
   * Where this visit happened, as a level-to-id map. `doc.collectedAt` is written by the sync pass,
   * so unsynced responses fall back to the form's own location input.
   */
  private locationOf(doc: any): {[level: string]: string} {
    // The record's own answer wins and collectedAt only fills gaps: the stamp is written at sync time
    // and goes stale when the location list is re-levelled.
    const map = {};
    this.locationValueOf(doc).forEach((node: any) => {
      if (node && node.level && node.value) { map[node.level] = String(node.value); }
    });
    Object.keys(doc.collectedAt || {}).forEach(level => {
      if (!(level in map) && doc.collectedAt[level]) { map[level] = String(doc.collectedAt[level]); }
    });
    return map;
  }

  /**
   * The first location answer on the response, found by shape (`{level, value, label}` entries),
   * not by input name. Not merged across several location questions.
   */
  private locationValueOf(doc: any): Array<any> {
    const inputs = inputsFrom(doc);
    for (const name of Object.keys(inputs)) {
      const value = inputs[name].value;
      if (Array.isArray(value) && value.some((node: any) => node && node.level)) { return value; }
    }
    return [];
  }

  /**
   * One level out of a level-to-something map, matched without regard to case: `school` and
   * `School` are the same level, and an exact lookup drops records written under older lists.
   */
  private atLevel<T>(map: {[level: string]: T}, level: string): T {
    if (!level || !map) { return undefined; }
    if (map[level] !== undefined) { return map[level]; }
    const wanted = level.toLowerCase();
    const key = Object.keys(map).find(name => name.toLowerCase() === wanted);
    return key === undefined ? undefined : map[key];
  }

  private schoolIdOf(doc: any, levels: CoachLevels): string {
    return this.atLevel(this.locationOf(doc), levels.school) || '';
  }

  private teacherIdOf(doc: any, levels: CoachLevels): string {
    return this.atLevel(this.locationOf(doc), levels.teacher) || '';
  }

  private asVisit(doc: any): Visit {
    return {date: this.visitDate(doc), outcomes: this.outcomesOf(doc), formId: formOf(doc), id: doc._id};
  }

  /**
   * The cached visit docs, narrowed to one form when named; no form means every form with feedback
   * (English and Swahili observations are one history).
   */
  private async docsForForm(formId?: string): Promise<Array<any>> {
    const docs = await this.visitDocs();
    return formId ? docs.filter(doc => formOf(doc) === formId) : docs;
  }

  /** Every completed visit to one teacher, newest first, in the shape the selection rules read. */
  async getVisits(teacherId: string, formId?: string): Promise<Array<Visit>> {
    const levels = await this.levels();
    const docs = await this.completedDocs(formId);
    return docs
      .filter(doc => this.teacherIdOf(doc, levels) === teacherId)
      .map(doc => this.asVisit(doc));
  }

  /**
   * The feedback a teacher has been given, newest first.
   *
   * `onlyDiscussed` is what the pre-visit brief wants: what was actually said, not everything the
   * app once proposed.
   */
  async getFeedbackHistory(teacherId: string, opts: {onlyDiscussed?: boolean, formId?: string} = {}):
      Promise<Array<VisitOutcome & {date: string, message?: string}>> {
    // Naming a form scopes the history to it as well as resolving its messages: a brief that quotes
    // a line from another form tells the coach they agreed something they never discussed here.
    const visits = await this.getVisits(teacherId, opts.formId);
    const byForm = await this.messagesByForm(visits, opts.formId);
    const rows = [];
    visits.forEach(visit => visit.outcomes
      .filter(o => !opts.onlyDiscussed || o.discussed)
      .forEach(o => {
        const item = o.itemId ? byForm[opts.formId || visit.formId][o.itemId] : null;
        rows.push(Object.assign({date: visit.date}, o, {message: (item && item.message) || ''}));
      }));
    return rows;
  }

  /**
   * The feedback items that word each visit, by form: a visit is worded by the form it was recorded
   * on (English and Swahili share item ids but differ in wording).
   */
  private async messagesByForm(visits: Array<Visit>, formId?: string):
      Promise<{[formId: string]: {[id: string]: any}}> {
    const byForm = {};
    for (const visit of visits) {
      const id = formId || visit.formId;
      if (!byForm[id]) { byForm[id] = await this.messagesById(id); }
    }
    return byForm;
  }

  /**
   * The feedback file's items, keyed by id and nothing else (tips can share a topic). An unknown id
   * must end as no message, never a plausible wrong one.
   */
  private async messagesById(formId?: string): Promise<{[id: string]: any}> {
    const file = await this.feedbackService.getFeedbackFile(formId);
    const byId: {[id: string]: any} = {};
    ((file && file.items) || []).forEach(item => { byId[item.id] = item; });
    return byId;
  }

  /**
   * One teacher's record, as a line per topic with everything said under it.
   * Every outcome is a step, discussed or not; volatility is measured over discussed steps only.
   * Steps run oldest first.
   */
  async topicHistory(teacherId: string, formId?: string): Promise<Array<CoachTopicLine>> {
    const visits = await this.getVisits(teacherId, formId);
    const byForm = await this.messagesByForm(visits, formId);

    const topics: {[topic: string]: Array<CoachTopicStep>} = {};
    // Each step's authored nudge, same order as its steps; only read for a stuck or slipped line.
    const nudges: {[topic: string]: Array<string>} = {};
    visits.slice().reverse().forEach(visit => visit.outcomes.forEach(outcome => {
      // Resolved by ID and by nothing else. Several tips can share a topic, told apart only by
      // their conditions, so guessing from topic and kind would show a coach advice they never
      // gave. No id, or an item since deleted, means no message -- never a wrong one.
      const item = outcome.itemId ? byForm[formId || visit.formId][outcome.itemId] : null;
      (topics[outcome.topic] = topics[outcome.topic] || []).push(<CoachTopicStep>{
        date: visit.date,
        visitId: visit.id || '',
        tag: outcome.tag,
        discussed: outcome.discussed,
        comment: outcome.comment || '',
        message: (item && item.message) || ''
      });
      (nudges[outcome.topic] = nudges[outcome.topic] || []).push((item && item.nudge) || '');
    }));

    // Numbered topics are ALL listed (owner 2026-10-27), a topic with no visit yet as an empty row.
    const order = this.topicOrder(formId);
    order.forEach(topic => { topics[topic] = topics[topic] || []; nudges[topic] = nudges[topic] || []; });

    const lines = Object.keys(topics).map(topic => {
      const steps = topics[topic];
      const discussed = steps.filter(step => step.discussed);
      let flips = 0;
      for (let i = 1; i < discussed.length; i++) {
        if (discussed[i].tag !== discussed[i - 1].tag) { flips++; }
      }
      // Where it stands: the last discussed step against the one before it. Two discussed tips in a
      // row is stuck; one discussed step alone is still a tip, or steady praise.
      const last = discussed[discussed.length - 1];
      const before = discussed[discussed.length - 2];
      let status: TopicStatus = !last ? '' : before ? changeOf(before.tag, last.tag)
        : last.tag === 'tip' ? 'stillTip' : 'steady';
      if (status === 'stillTip' && before) { status = 'stuck'; }
      // How long it has been a tip, in visits: offered counts here, discussed or not.
      const tipDates = [];
      for (let i = steps.length - 1; i >= 0 && steps[i].tag === 'tip'; i--) {
        if (tipDates.indexOf(steps[i].date) === -1) { tipDates.push(steps[i].date); }
      }
      return <CoachTopicLine>{
        topic,
        // Newest first for the screen, but reverse only after `flips` and `stillTip` are computed chronologically.
        steps: steps.slice().reverse(),
        flips,
        stillTip: discussed.length > 0 && discussed[discussed.length - 1].tag === 'tip',
        status,
        stuckFor: tipDates.length,
        // The advice is not landing: offer the latest discussed tip's different way in.
        nudge: status === 'stuck' || status === 'slipped' ? nudges[topic][steps.indexOf(last)] : ''
      };
    });
    // Numbered: the form's own order, so the record reads like the observation it summarises.
    if (order.length) { return lines.sort((a, b) => order.indexOf(a.topic) - order.indexOf(b.topic)); }
    // The topics that need the coach first; a flipped topic before a settled one within a status.
    return lines.sort((a, b) =>
      (STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)) || (b.flips - a.flips));
  }

  /** How one teacher is moving, over the window this form configures. */
  async getTeacherProgression(teacherId: string, formId?: string): Promise<Trend> {
    // The dot is a verdict on this form's own observations. Netting another form's visits into it
    // can reverse it outright.
    return this.trendOf(await this.getVisits(teacherId, formId), formId);
  }

  /**
   * One teacher's dot, over the named form's window or else the newest visit's form's.
   *
   * ponytail: a teacher seen on two forms with different windows gets the newest visit's window;
   * the twins in this group set the same one.
   */
  private async trendOf(visits: Array<Visit>, formId?: string): Promise<Trend> {
    return trend(visits, await this.trendWindow(formId || (visits[0] && visits[0].formId)));
  }

  private async trendWindow(formId?: string): Promise<number> {
    if (!formId) { return DEFAULT_TREND_WINDOW; }
    const file = await this.feedbackService.getFeedbackFile(formId);
    const configured = parseInt(String(file.settings && file.settings.trendWindow), 10);
    return isNaN(configured) ? DEFAULT_TREND_WINDOW : configured;
  }

  /**
   * Home's visits: completed ones only (owner 2026-10-19). A draft is reached from the + sheet's
   * Pending list, so a school or teacher seen only in a draft is not on Home yet.
   */
  private async completedDocs(formId?: string): Promise<Array<any>> {
    return (await this.docsForForm(formId)).filter(doc => doc.complete);
  }

  async listTeachers(schoolId: string, formId?: string): Promise<Array<CoachTeacher>> {
    const levels = await this.levels();
    const docs = (await this.completedDocs(formId))
      .filter(doc => this.schoolIdOf(doc, levels) === schoolId);
    const byTeacher: {[id: string]: Array<any>} = {};
    docs.forEach(doc => {
      const id = this.teacherIdOf(doc, levels);
      if (!id) { return; }
      (byTeacher[id] = byTeacher[id] || []).push(doc);
    });
    return Promise.all(Object.keys(byTeacher).map(async id => {
      const teacherDocs = byTeacher[id];
      return <CoachTeacher>{
        id,
        label: this.labelOf(teacherDocs[0], levels.teacher) || id,
        schoolId,
        lastVisit: this.visitDate(teacherDocs[0]),
        visitCount: teacherDocs.length,
        trend: await this.trendOf(teacherDocs.map(doc => this.asVisit(doc)), formId)
      };
    }));
  }

  async listSchools(formId?: string): Promise<Array<CoachSchool>> {
    const levels = await this.levels();
    const docs = await this.completedDocs(formId);
    const bySchool: {[id: string]: Array<any>} = {};
    const orphans: Array<any> = [];
    docs.forEach(doc => {
      const id = this.schoolIdOf(doc, levels);
      // - NOT DROPPED ANY MORE. A record naming a level this list no longer has is still a visit
      // the coach made, and silently losing it is worse than showing it unmatched.
      if (!id) { orphans.push(doc); return; }
      (bySchool[id] = bySchool[id] || []).push(doc);
    });
    const matched = await Promise.all(Object.keys(bySchool).map(async id => {
      const schoolDocs = bySchool[id];
      const byTeacher: {[t: string]: Array<any>} = {};
      schoolDocs.forEach(doc => {
        const t = this.teacherIdOf(doc, levels);
        if (t) { (byTeacher[t] = byTeacher[t] || []).push(doc); }
      });
      const teacherTrends = await Promise.all(Object.keys(byTeacher)
        .map(t => this.trendOf(byTeacher[t].map(doc => this.asVisit(doc)), formId)));
      return <CoachSchool>{
        id,
        label: this.labelOf(schoolDocs[0], levels.school) || id,
        teacherCount: Object.keys(byTeacher).length,
        visitCount: schoolDocs.length,
        lastVisit: this.visitDate(schoolDocs[0]),
        parentLabel: levels.parent ? this.labelOf(schoolDocs[0], levels.parent) : '',
        trend: rollUpTrend(teacherTrends)
      };
    }));
    return matched.concat(this.recoveredFromRecords(orphans));
  }

  /**
   * Visits whose location names a level the current list lacks, grouped by the deepest node each
   * record stored. No list lookup, filtering or trend; empty on a healthy list.
   */
  private recoveredFromRecords(docs: Array<any>): Array<CoachSchool> {
    const byNode: {[id: string]: Array<any>} = {};
    const nodeOf: {[id: string]: any} = {};
    docs.forEach(doc => {
      const path = this.locationValueOf(doc).filter((node: any) => node && node.value);
      const deepest = path[path.length - 1];
      // Nothing to show it under. A record with no location answer at all is not a place.
      if (!deepest) { return; }
      const id = String(deepest.value);
      nodeOf[id] = deepest;
      (byNode[id] = byNode[id] || []).push(doc);
    });
    return Object.keys(byNode).map(id => {
      const nodeDocs = byNode[id];
      const node = nodeOf[id];
      return <CoachSchool>{
        id,
        label: node.label ? String(node.label) : id,
        teacherCount: 0,
        visitCount: nodeDocs.length,
        lastVisit: this.visitDate(nodeDocs[0]),
        parentLabel: '',
        trend: rollUpTrend([]),
        fromRecord: true,
        levelName: node.level ? String(node.level) : ''
      };
    });
  }

  /**
   * The label a location input recorded for one level, so no second read of the location list is
   * needed and device-added schools still show their name.
   */
  private labelOf(doc: any, level: string): string {
    if (!level) { return ''; }
    const wanted = level.toLowerCase();
    // Case-insensitive for the same reason `atLevel` is: a record written under the lowercase
    // list carries `school`, and an exact match returns the id instead of the school's name.
    const node = this.locationValueOf(doc)
      .filter((entry: any) => entry && entry.level && entry.label &&
                              String(entry.level).toLowerCase() === wanted)[0];
    return node ? String(node.label) : '';
  }


  /**
   * The forms a coach can start, in the order the picker shows them.
   *
   * Everything listed in forms.json except the platform forms -- a coach does more than observe,
   * and a book inventory or a child spot-check belongs in the same picker as an observation.
   */
  async listStartableForms(): Promise<Array<{id: string, title: string, hasFeedback: boolean}>> {
    const forms = await this.feedbackService.getFormList();
    const out = [];
    for (const form of (forms || [])) {
      if (isUnlistedForm(form)) { continue; }
      // The editor's Archive sets `archived` and leaves `listed` alone, so an archived form is
      // still `listed: true` and has to be refused on its own flag.
      if (form['archived'] === true) { continue; }
      const items = await this.feedbackService.getFeedbackItems(form.id);
      out.push({
        id: form.id,
        title: form['title'] || form.id,
        hasFeedback: !!(items && items.length)
      });
    }
    return out;
  }

  /**
   * The ancestor path down to one location node, in the shape a tangy-location input stores; null
   * when the id is not in the list. Padded to the full list depth with empty values, because
   * tangy-location renders one select per entry and only scaffolds levels when the value is empty.
   */
  async locationPathTo(targetId: string): Promise<Array<any>> {
    if (!targetId) { return null; }
    const list = await this.appConfigService.getLocationList();
    const levels = (list && list.locationsLevels) || [];

    const walk = (nodes, depth, trail) => {
      for (const id of Object.keys(nodes || {})) {
        const node = nodes[id];
        const step = {level: levels[depth] || '', value: node.id || id, label: node.label || id};
        const path = trail.concat([step]);
        if ((node.id || id) === targetId) { return path; }
        const found = walk(node.children, depth + 1, path);
        if (found) { return found; }
      }
      return null;
    };

    const found = walk(list && list.locations, 0, []);
    if (!found) { return null; }
    const padded = found.slice();
    for (let depth = padded.length; depth < levels.length; depth++) {
      padded.push({level: levels[depth], value: '', label: ''});
    }
    return padded;
  }

  /**
   * Cut the path down to the levels the form's `show-levels` asks for (empty means all). A declared
   * level not yet drilled to is kept as an empty entry, or its select would not render.
   */
  private fitToLevels(path: Array<any>, showLevels: string): Array<any> {
    if (!path || !path.length) { return path; }
    const declared = String(showLevels || '').split(',')
      .map(level => level.trim()).filter(level => !!level);
    if (!declared.length) { return path; }
    return declared.map(level => {
      const step = path.filter(entry => String(entry.level) === level)[0];
      return step || {level, value: '', label: ''};
    });
  }

  /** The item that already holds this input, so a prefill lands on the page that asks for it. */
  private itemHolding(response: any, name: string): any {
    const items = (response && response.items) || [];
    const holder = items.filter(item =>
      (item.inputs || []).some(input => input.name === name))[0];
    return holder || items[0];
  }

  /**
   * Start a response with its location pre-stored on the response before the form renders. Existing
   * inputs on the first item are kept, not replaced wholesale.
   */
  async startResponse(args: {formId: string, schoolId?: string, teacherId?: string, locationInputName?: string}):
      Promise<string> {
    const path = await this.locationPathTo(args.teacherId || args.schoolId);
    const container: any = document.createElement('div');
    container.innerHTML = await this.tangyFormService.getFormMarkup(args.formId, null);
    const formEl: any = container.querySelector('tangy-form');
    formEl.style.display = 'none';
    document.body.appendChild(container);
    try {
      formEl.newResponse();
      // THE FORM'S OWN LOCATION INPUT, whatever it is called. Writing to a hard-coded `location`
      // put the prefill in an input the form does not have the moment someone renamed it in the
      // editor, and the form opened blank with no error anywhere.
      const locationEl: any = container.querySelector('tangy-location');
      const name = (locationEl && locationEl.getAttribute('name'))
        || args.locationInputName || 'location';
      const fitted = this.fitToLevels(path, locationEl && locationEl.getAttribute('show-levels'));
      if (fitted && fitted.length) {
        const item = this.itemHolding(formEl.response, name);
        const inputs = (item.inputs || []).filter(input => input.name !== name);
        inputs.push({name, tagName: 'TANGY-LOCATION', value: fitted});
        item.inputs = inputs;
      }
      await this.tangyFormService.saveResponse(formEl.response);
      this.reset();
      return formEl.response._id;
    } finally {
      // Whatever happened, do not leave a hidden form parked in the document.
      container.remove();
    }
  }

  /**
   * The summary item's slots, ready to render; the form's `on-open` hook only asks for this and paints it.
   * `previousComment` is coach-typed: never pass it to `label` or `hintText` (rendered as innerHTML);
   * paint it with `textContent`.
   */
  async summarySlots(args: {formId: string, response?: any, inputs?: any, teacherId?: string, percentile?: any}):
      Promise<Array<SummarySlot>> {
    const picked = await this.matchFeedback(args);
    // Scoped to THIS form. Unscoped, the line quoted back as what the teacher agreed last time
    // could come from a different form's visit entirely.
    const history = await this.historyBefore(args);
    const discussed = (visit: Visit, topic: string) =>
      visit.outcomes.find(o => o.topic === topic && o.discussed);
    const slots = picked.map(item => {
      // History is newest first, so the first visit with a comment on the topic is the latest said.
      const said = history.map(visit => discussed(visit, item.formItem))
        .find(outcome => outcome && outcome.comment);
      const before = history[0] ? discussed(history[0], item.formItem) : undefined;
      const change = before ? changeOf(before.tag, item.tag) : '';
      return <SummarySlot>{
        id: item.id,
        topic: item.formItem,
        tag: item.tag || '',
        message: item.message || '',
        previousComment: (said && said.comment) || '',
        followUp: !!before,
        previousTag: before ? before.tag : '',
        previousDate: before ? history[0].date : '',
        change,
        // A tip again, or a tip after a praise: the advice is not landing, so offer the item's nudge.
        nudge: ((change === 'stillTip' || change === 'slipped') && item.nudge) || ''
      };
    });
    // Follow-ups first, then the rest. Within each, messages on one topic sit together -- the page
    // paints them as one card -- and topics keep the shortlist's own order. Then numbered for boxes.
    const byTopic = (list: Array<SummarySlot>) => {
      const topics = list.map(s => s.topic).filter((topic, i, all) => all.indexOf(topic) === i);
      return [].concat(...topics.map(topic => list.filter(s => s.topic === topic)));
    };
    // Numbered topics: the form's order and nothing else (owner 2026-10-27), follow-ups included.
    // A stable sort, so one topic's messages keep the shortlist's order between themselves.
    const order = this.topicOrder(args.formId);
    const ordered = order.length
      ? slots.slice().sort((a, b) => order.indexOf(a.topic) - order.indexOf(b.topic))
      : byTopic(slots.filter(s => s.followUp)).concat(byTopic(slots.filter(s => !s.followUp)));
    return ordered.map((s, index) => Object.assign(s, {slot: index + 1}));
  }

  /**
   * This teacher's visits on this form, newest first, without the visit being filled (already saved,
   * so it would otherwise count as the last visit).
   */
  private async historyBefore(args: {formId: string, response?: any, teacherId?: string}): Promise<Array<Visit>> {
    if (!args.teacherId) { return []; }
    const own = args.response && args.response._id;
    return (await this.getVisits(args.teacherId, args.formId)).filter(visit => !own || visit.id !== own);
  }

  /**
   * What to show this coach at the end of this observation; judgement is in `selectFeedback`.
   * `percentile` is optional (band-only items do not fire without it).
   */
  async matchFeedback(args: {
    formId: string, inputs?: any, response?: any, teacherId?: string, percentile?: any
  }): Promise<Array<Feedback>> {
    const file = await this.loadTopics(args.formId);
    const inputs = args.inputs || inputsFrom(args.response);
    // This form's own history. `regression` and `unresolved` both read the LAST visit, so a visit
    // on another form landing in front would fire them against a conversation that never happened.
    const history = await this.historyBefore(args);
    return selectFeedback({
      items: this.itemsByTopic(args.formId, file.items),
      inputs,
      percentile: args.percentile === undefined ? null : args.percentile,
      history,
      rules: file.settings.rules,
      limits: file.settings.limits
    });
  }

  /**
   * Every response on this device (all forms, not only feedback ones), newest first, incomplete first.
   */
  async listResponses(opts: {limit?: number, schoolId?: string, teacherId?: string} = {}): Promise<Array<any>> {
    const levels = await this.levels();
    const forms = await this.feedbackService.getFormList();
    const titles = {};
    (forms || []).forEach(form => { titles[form.id] = form['title'] || form.id; });

    const db = <any>await this.userService.getUserDatabase();
    const rows = [];
    for (const form of (forms || [])) {
      if (isUnlistedForm(form)) { continue; }
      // - ASKED ONCE PER FORM, NOT ONCE PER RESPONSE. A form with no feedback has no summary to
      // fill in, so it can never be waiting on one -- and a device holding a hundred stock counts
      // would otherwise read the same file a hundred times to learn that.
      const carriesFeedback = ((await this.feedbackService.getFeedbackItems(form.id)) || []).length > 0;
      (await this.responsesOf(db, form.id)).forEach(doc => {
        // Scoped to wherever the + was tapped. Opened inside a teacher record this is that
        // teacher work; inside a school, that school. From Home neither is set and the list is
        // the whole device, which is the only place a coach asks that question.
        if (opts.teacherId && this.teacherIdOf(doc, levels) !== opts.teacherId) { return; }
        if (opts.schoolId && this.schoolIdOf(doc, levels) !== opts.schoolId) { return; }
        rows.push({
          id: doc._id,
          formId: form.id,
          title: titles[form.id] || form.id,
          date: this.visitDate(doc),
          // `date` is when the visit happened; this screen asks when the record was made.
          at: this.savedAt(doc),
          complete: !!doc.complete,
          // Submitted is not delivered: the summary is filled in after the form is locked. A form
          // that carries no feedback has no summary to fill, so it is never waiting on one.
          feedbackDone: !doc.complete || !carriesFeedback
            || this.outcomesOf(doc).some(outcome => outcome.discussed),
          // Where it was collected, in the coach's words -- a list of dates alone cannot be told
          // apart. Teacher if the response reached that level, otherwise the school.
          where: this.labelOf(doc, levels.teacher) || this.labelOf(doc, levels.school) || ''
        });
      });
    }
    rows.sort((a, b) => {
      if (a.complete !== b.complete) { return a.complete ? 1 : -1; }
      // Newest WORK first, which is what a coach coming back to finish something is looking for.
      return (dateKey(b.at) - dateKey(a.at)) || String(b.at).localeCompare(String(a.at));
    });
    const limit = opts.limit || 25;
    return rows.slice(0, limit);
  }

  /**
   * The coach's own dashboard for the device: visit docs handed to the pure `summarise`. Single coach only.
   */
  async reportSummary(opts: {staleDays?: number} = {}): Promise<CoachReport> {
    const levels = await this.levels();
    const docs = await this.completedDocs();
    // Each visit's own form's items, read once per form.
    const itemsByForm: {[formId: string]: Array<Feedback>} = {};
    for (const doc of docs) {
      const formId = formOf(doc);
      if (!itemsByForm[formId]) {
        const file = await this.loadTopics(formId);
        itemsByForm[formId] = this.itemsByTopic(formId, (file && file.items) || []);
      }
    }
    const visits: Array<ReportVisit> = docs.map(doc => ({
      id: doc._id,
      date: this.visitDate(doc),
      schoolId: this.schoolIdOf(doc, levels),
      teacherId: this.teacherIdOf(doc, levels),
      teacherLabel: this.labelOf(doc, levels.teacher),
      outcomes: this.outcomesOf(doc),
      // The conditions re-run on the saved answers: every topic the visit observed, not only the
      // few the quota let through to the coach. That is what "on track" is scored on.
      matched: matchItems(itemsByForm[formOf(doc)], inputsFrom(doc), null)
        .filter(item => item.formItem)
        .map(item => ({topic: item.formItem, tag: item.tag || ''}))
    }));

    // At risk is the trend verdict the school and teacher screens already print, worked out the
    // same way, so the three can never disagree about one teacher.
    const byTeacher: {[id: string]: Array<Visit>} = {};
    docs.forEach(doc => {
      const id = this.teacherIdOf(doc, levels);
      if (id) { (byTeacher[id] = byTeacher[id] || []).push(this.asVisit(doc)); }
    });
    const trends: {[id: string]: TrendVerdict} = {};
    for (const id of Object.keys(byTeacher)) { trends[id] = (await this.trendOf(byTeacher[id])).verdict; }

    const config: any = await this.appConfigService.getAppConfig();
    const configured = parseInt(String(config && config.coachProperties && config.coachProperties.staleDays), 10);
    return summarise(visits, {
      now: new Date().toISOString(),
      staleDays: opts.staleDays || (configured > 0 ? configured : DEFAULT_STALE_DAYS),
      trends,
      topics: this.topicOrder()
    });
  }
}
