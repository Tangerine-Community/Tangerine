// Attendance status rule shared by core Teach and custom Teach apps (T.teach.attendanceRules).
// Codes, numeric or text: present = 1, absent = 2, left_early = 3; a row stores `status` and `absent`.
// Inputs after `status` are follow-up questions; `missed_sessions` asks one after N absences in a row.

// ponytail: regex tag scanner, not DOMParser; assumes inputs are not nested or self-closing.

export type Role = 'present' | 'absent' | 'left_early';
export interface StatusOption { value: string; label: string; image: string | null; }
export interface FollowUp { name: string; showIf: string; html: string; }
export interface StatusConfig {
  options: StatusOption[]; followUps: FollowUp[];
  layout: string | null; orientation: string | null; imageDisplay: string | null;
}

const ROLES: { [code: string]: Role } = {
  '1': 'present', present: 'present',
  '2': 'absent', absent: 'absent',
  '3': 'left_early', left_early: 'left_early',
};

export function statusRole(value: any): Role | null {
  if (value == null) { return null; }
  return ROLES[String(value).trim().toLowerCase()] || null;
}

const TAG = /<(tangy-[\w-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const CONTAINERS = ['tangy-form', 'tangy-form-item'];

function attr(attrs: string, name: string): string | null {
  const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrs))) {
    if (m[1] === name) { return decode(m[2] !== undefined ? m[2] : m[3]); }
  }
  return null;
}

// An attribute as the browser reads it: a form saved by the editor may store `&&` as `&amp;&amp;`.
function decode(v: string): string {
  return v.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, e) =>
    ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" } as any)[e]);
}

function closeIndex(html: string, tag: string, from: number): number {
  const i = html.indexOf('</' + tag + '>', from);
  return i < 0 ? html.length : i;
}

export function optionsOf(html: string): StatusOption[] {
  const options: StatusOption[] = [];
  const optRe = /<option((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/option>/g;
  let o: RegExpExecArray | null;
  while ((o = optRe.exec(String(html || '')))) {
    options.push({ value: attr(o[1], 'value'), label: o[2].trim(), image: attr(o[1], 'image') });
  }
  return options;
}

export function readStatusConfig(formHtml: string): StatusConfig | null {
  const html = String(formHtml || '');
  const tag = new RegExp(TAG.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = tag.exec(html))) {
    if (attr(m[2], 'name') !== 'status') { continue; }
    const end = closeIndex(html, m[1], tag.lastIndex);
    const options = optionsOf(html.slice(tag.lastIndex, end));
    // A status input with no options yet (half-built in the editor) is no status input.
    if (!options.length) { return null; }
    const followUps: FollowUp[] = [];
    const after = html.slice(end + m[1].length + 3);
    const re = new RegExp(TAG.source, 'g');
    let f: RegExpExecArray | null;
    while ((f = re.exec(after))) {
      if (CONTAINERS.indexOf(f[1]) >= 0) { continue; }
      const stop = closeIndex(after, f[1], re.lastIndex) + f[1].length + 3;
      followUps.push({ name: attr(f[2], 'name'), showIf: attr(f[2], 'show-if') || '', html: after.slice(f.index, stop) });
      re.lastIndex = stop;
    }
    return {
      options, followUps,
      layout: attr(m[2], 'layout'), orientation: attr(m[2], 'orientation'), imageDisplay: attr(m[2], 'image-display'),
    };
  }
  return null;
}

// Only the simple shapes are read, on purpose: no eval in the register.
//   status:          `getValue('status') === 'x'` or `status == 'x'`
//   missed sessions: `getValue('missed_sessions') <op> N` with op one of == === != !== > >= < <=
const SHOW_IF_STATUS = /(?:getValue\(\s*['"]status['"]\s*\)|(?:^|[^\w$.])status)\s*===?\s*['"]([^'"]*)['"]/;
const SHOW_IF_MISSED = /getValue\(\s*['"]missed_sessions['"]\s*\)\s*(===?|!==?|>=|<=|>|<)\s*(\d+)/;

function missedHolds(showIf: string, missed: number): boolean {
  const m = SHOW_IF_MISSED.exec(showIf);
  if (!m) { return true; }
  const n = Number(m[2]);
  switch (m[1]) {
    case '==': case '===': return missed === n;
    case '!=': case '!==': return missed !== n;
    case '>': return missed > n;
    case '>=': return missed >= n;
    case '<': return missed < n;
    default: return missed <= n;
  }
}

// The follow-ups asked for this status. A follow-up with no show-if belongs to every option.
export function followUpsFor(status: any, cfg: StatusConfig | null, ctx: { missed?: number } = {}): FollowUp[] {
  if (!cfg || !cfg.followUps) { return []; }
  const missed = Number(ctx && ctx.missed) || 0;
  return cfg.followUps.filter(f => {
    if (!f.showIf) { return true; }
    const m = SHOW_IF_STATUS.exec(f.showIf);
    return !!m && m[1].trim().toLowerCase() === String(status).trim().toLowerCase() && missedHolds(f.showIf, missed);
  });
}

// Returns a row's role from its status code, then its absent flag; null when unmarked.
export function roleOfRow(row: any): Role | null {
  const r = row || {};
  const coded = r.status != null && r.status !== '' ? statusRole(r.status) : null;
  if (coded) { return coded; }
  if (r.absent === true) { return 'absent'; }
  if (r.absent === false) { return 'present'; }
  // An unknown code with no flags: applyStatus writes those as absent.
  return coded === null && r.status != null && r.status !== '' ? 'absent' : null;
}

// A tap. With a status input: store the option value, write absent from its role (an option with
// no known code counts as absent, as before), keep only the answers of the follow-ups this tap asked.
// Without one: `absent` only.
export function applyStatus(row: any, status: any, answers: any, cfg: StatusConfig | null, ctx: { missed?: number } = {}): any {
  if (!cfg) {
    const plain = Object.assign({}, row, { absent: statusRole(status) === 'absent' });
    delete plain.status; delete plain.late;
    return plain;
  }
  const role = statusRole(status) || 'absent';
  const out = Object.assign({}, row, { status, absent: role === 'absent' });
  delete out.late;
  const mine = followUpsFor(status, cfg, ctx).map(f => f.name);
  // A return reason stamped on a past absent row (stampRun: no reason_covers) belongs to that row,
  // not to a tap: an edit of that register keeps it. Today's own reason (with reason_covers) goes.
  const stamped = role === 'absent' && !row.reason_covers ? returnReasonFields(cfg) : [];
  (cfg.followUps || []).forEach(f => {
    if (mine.indexOf(f.name) >= 0 && answers && answers[f.name] !== undefined) { out[f.name] = answers[f.name]; }
    else if (stamped.indexOf(f.name) < 0) { delete out[f.name]; }
  });
  delete out.reason_covers; // withReturnReason writes it again when this tap asked the reason
  return out;
}

// The absent registers just before `date` for this learner, oldest first: walk back, step over
// registers without the learner (not enrolled then), stop at any other status.
export function missedRun(registers: any[], learnerId: string, date: string): any[] {
  const before = (registers || []).filter(d => d && d.reportDate < date)
    .sort((a, b) => (a.reportDate < b.reportDate ? 1 : a.reportDate > b.reportDate ? -1 : 0));
  const run = [];
  for (const doc of before) {
    const r = (doc.attendanceList || []).find((x: any) => x && x.id === learnerId);
    if (!r) { continue; }
    if (roleOfRow(r) !== 'absent') { break; }
    run.unshift(doc);
  }
  return run;
}

// Copies of the covered registers with `field` set (or removed, for an empty reason) on the learner's
// absent row. Every other row stays as it is; the input is untouched.
export function stampRun(run: any[], learnerId: string, field: string, reason: any): any[] {
  return (run || []).map(doc => Object.assign({}, doc, {
    attendanceList: (doc.attendanceList || []).map((r: any) => {
      if (!r || r.id !== learnerId || roleOfRow(r) !== 'absent') { return r; }
      const next = Object.assign({}, r);
      if (reason) { next[field] = reason; } else { delete next[field]; }
      return next;
    }),
  }));
}

// The follow-ups that are return reasons: their show-if reads missed_sessions.
export function returnReasonFields(cfg: StatusConfig | null): string[] {
  return ((cfg && cfg.followUps) || []).filter(f => SHOW_IF_MISSED.test(f.showIf)).map(f => f.name);
}

// Today's row carrying the return reason and the registers it covers, comma-joined (date, or date:period).
export function withReturnReason(row: any, field: string, reason: any, run: any[]): any {
  if (reason === undefined || reason === null || reason === '') {
    const out = Object.assign({}, row); delete out[field]; delete out.reason_covers; return out;
  }
  return Object.assign({}, row, {
    [field]: reason,
    reason_covers: (run || []).map(d => d.period ? d.reportDate + ':' + d.period : d.reportDate).join(','),
  });
}

// Returns the return-reason questions a present row still lacks after `run` missed sessions.
// An unmarked row counts as present. Empty means no "Add reason" link.
export function reasonToAdd(row: any, cfg: StatusConfig | null, run: any[]): FollowUp[] {
  if (!cfg || !run || !run.length) { return []; }
  const status = statusOfRow(row, cfg);
  if (statusRole(status) !== 'present') { return []; }
  const fields = returnReasonFields(cfg);
  const r = row || {};
  return followUpsFor(status, cfg, { missed: run.length })
    .filter(f => fields.indexOf(f.name) >= 0 && (r[f.name] === undefined || r[f.name] === null || r[f.name] === ''));
}

// The option a row shows. Rows written without a status carry only the flags: map those onto the
// option whose code matches; an unmarked row shows the first option.
export function statusOfRow(row: any, cfg: StatusConfig): string {
  const r = row || {};
  if (r.status != null && r.status !== '') { return String(r.status); }
  const role = roleOfRow(r);
  const hit = role && cfg.options.find(o => statusRole(o.value) === role);
  return hit ? hit.value : cfg.options[0].value;
}

// A tangy element's .value as the row stores it: radios -> the chosen option's name,
// checkbox -> boolean, everything else -> its value.
export function answerOf(tag: string, v: any): any {
  if (Array.isArray(v)) { const on = v.find(o => o && o.value); return on ? on.name : ''; }
  if (/checkbox/i.test(tag)) { return v === 'on' || v === true; }
  return v == null ? '' : v;
}

// The reverse, to prefill an element from a stored answer.
export function toElementValue(tag: string, v: any, html: string): any {
  if (/radio/i.test(tag)) {
    const names = (String(html || '').match(/<option\b[^>]*\bvalue\s*=\s*["'][^"']*["']/g) || [])
      .map(o => /value\s*=\s*["']([^"']*)["']/.exec(o)[1]);
    return names.map(n => ({ name: n, value: n === v ? 'on' : '' }));
  }
  if (/checkbox/i.test(tag)) { return v ? 'on' : ''; }
  return v;
}

// Required follow-ups left empty: Save stays shut until they are answered.
export function missingRequired(followUps: FollowUp[], answers: any): string[] {
  const head = (h: string) => (/^<[^>]*>/.exec(h) || [''])[0];
  return (followUps || [])
    .filter(f => /\srequired(?:[\s=>]|$)/.test(head(f.html)))
    .filter(f => { const v = answers && answers[f.name]; return v === undefined || v === null || v === '' || v === false; })
    .map(f => f.name);
}
