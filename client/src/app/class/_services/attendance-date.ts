// Which attendance date may be opened: never a future date. ISO strings compare as text (no Date, no timezone).
// Editable date: any day up to today opens. Fixed date: a past day opens read-only only if its register exists.

export const NO_REGISTER_MESSAGE = 'No register for this date. Only dates with a register can be opened.';

export interface DateAccessQuery {
  day: string;
  today: string;
  editable: boolean;
  hasRegister: boolean;
}

export interface DateAccess {
  ok: boolean;
  readOnly: boolean;
  mayBegin: boolean;
  message?: string;
}

export function clampDate(day: string, today: string): string {
  if (!day) { return today; }
  return day > today ? today : day;
}

export function dateAccess(q: DateAccessQuery): DateAccess {
  const { day, today, editable, hasRegister } = q;
  if (!day || day > today) { return { ok: false, readOnly: false, mayBegin: false }; }
  if (editable || day === today) { return { ok: true, readOnly: false, mayBegin: true }; }
  if (hasRegister) { return { ok: true, readOnly: true, mayBegin: false }; }
  return { ok: false, readOnly: false, mayBegin: false, message: NO_REGISTER_MESSAGE };
}
