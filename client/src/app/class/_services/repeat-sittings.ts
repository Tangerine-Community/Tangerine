/**
 * Re-sits of one section of a Teach assessment: each is its own record (`repeatOf` = main record id, `repeatSection`).
 * Only forms with `repeatable: true` allow them; `maxRepeats` caps per section.
 * `poolSittings` returns one row per child and section (latest sitting) so a child is never counted twice.
 */

export interface RepeatSettings { repeatable: boolean; maxRepeats: number | null; }

export function repeatSettings(formInfo: any): RepeatSettings {
  const repeatable = !!formInfo && formInfo.repeatable === true;
  const max = repeatable ? Number(formInfo.maxRepeats) : NaN;
  return { repeatable, maxRepeats: Number.isFinite(max) && max >= 0 ? max : null };
}

/** How many more re-sits of a section are allowed, given how many it already has. */
export function repeatsLeft(settings: RepeatSettings, repeatsUsed: number): number {
  if (!settings.repeatable) { return 0; }
  if (settings.maxRepeats === null) { return Infinity; }
  return Math.max(0, settings.maxRepeats - (repeatsUsed || 0));
}

export function isRepeat(doc: any): boolean {
  return !!(doc && doc.repeatOf);
}

/**
 * Collapse transformResultSet rows to one per (child, section). The main record's sitting is first -- a
 * re-sit is only offered once the section was sat in the main record -- then re-sits by start time.
 */
export function poolSittings(rows: any[]): any[] {
  const byKey = new Map<string, any[]>();
  for (const r of rows || []) {
    if (!r) { continue; }
    const key = r.studentId + '\u0000' + r.formId;
    if (!byKey.has(key)) { byKey.set(key, []); }
    byKey.get(key).push(r);
  }
  const out: any[] = [];
  byKey.forEach(list => {
    const sittings = list.slice().sort(bySittingOrder);
    out.push(Object.assign({}, sittings[sittings.length - 1], { sittings }));
  });
  return out;
}

function bySittingOrder(a: any, b: any): number {
  const ra = a.repeatOf ? 1 : 0;
  const rb = b.repeatOf ? 1 : 0;
  if (ra !== rb) { return ra - rb; }
  return ((a.startDatetime || 0) - (b.startDatetime || 0)) || String(a._id).localeCompare(String(b._id));
}

/** 1 for the main record; 2, 3, ... for re-sits of the same section, by the date each was done. */
export function repeatNumber(doc: any, siblings: any[]): number {
  if (!isRepeat(doc)) { return 1; }
  const same = (siblings || []).filter(s => s && s._id !== doc._id
    && s.repeatOf === doc.repeatOf && s.repeatSection === doc.repeatSection);
  const ordered = same.concat([doc]).sort((a, b) =>
    ((a.startUnixtime || 0) - (b.startUnixtime || 0)) || String(a._id).localeCompare(String(b._id)));
  return ordered.indexOf(doc) + 2;
}

/** Eval-log line id: today's name for the first sitting, `_r2`, `_r3`... for re-sits. */
export function evalLogId(studentId: string, curriculumId: string, itemId: string, repeat: number): string {
  const base = `student-log_${studentId}_${curriculumId}_${itemId}`;
  return repeat > 1 ? `${base}_r${repeat}` : base;
}
