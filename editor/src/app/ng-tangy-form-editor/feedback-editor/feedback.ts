// The sentinel a feedback item carries in `percentile` when its message answers for
// EVERY band rather than one. A string, so it can never collide with the numeric band
// ids, and exported so the client and the editor agree on the spelling.
export const FEEDBACK_ALL_PERCENTILES = 'all';

// The sentinel a feedback item carries in `formItem` when it answers for every subtask of
// the form rather than one. Lets a single lesson be written once per form instead of once
// per subtask, which is what the same message repeated across 40 subtasks really meant.
export const FEEDBACK_ALL_FORM_ITEMS = '*';

// What an item is FOR, so a form can carry several kinds of feedback at once and each
// surface can show the kind it is about. 'other' carries its own label in `tagLabel`.
export const FEEDBACK_TAGS = ['activity', 'lesson', 'other'];

export class Feedback {
  // Stable identity, so a form can hold several items for the same subtask and band
  // (one activity, one lesson) — the old key of (formItem, percentile) allowed exactly one.
  // Missing on items written before per-form feedback files; callers must tolerate that.
  id:string;
  formItem:string;
  formItemName:string;
  // A band id (0-4 by default), or FEEDBACK_ALL_PERCENTILES for a single message
  // covering the whole subtask.
  percentile:number|string;
  percentileTitle:string;
  // One of FEEDBACK_TAGS. Empty on items that predate tagging.
  tag:string;
  // The author's own word for the kind, used when tag === 'other' (SEF's is 'Kuandika').
  tagLabel:string;
  example:string;
  skill:string;
  assignment:string;
  message:string;
  // Optional message to the teacher for a stuck or exhausted student. Scoped by the item's band;
  // an `all` nudge answers for any score, including a child with no score yet.
  nudge:string;
  // Condition over the response's answers, like skip logic (`getValue('q1') === 'yes'`); lets an item fire
  // with no score. An empty condition never matches, so band-only items are unaffected.
  condition:string;
  customJSCode: string;
  messageTruncated: string; // for listing
  calculatedScore:string;
  percentileRange: string;
}
