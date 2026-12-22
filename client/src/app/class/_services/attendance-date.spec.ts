import { clampDate, dateAccess, NO_REGISTER_MESSAGE } from './attendance-date';

// The attendance date rule (owner 2026-11-06): never a future date; with an editable date any
// past day opens and may start a register; with a fixed date only today, or a past day that
// already has a register, and that one read-only.
describe('clampDate', () => {
  const TODAY = '2026-11-06';

  it('brings a future date back to today', () => {
    expect(clampDate('2026-11-20', TODAY)).toBe(TODAY);
  });

  it('leaves today and any past date alone', () => {
    expect(clampDate(TODAY, TODAY)).toBe(TODAY);
    expect(clampDate('2026-11-02', TODAY)).toBe('2026-11-02');
  });

  it('reads an empty date as today', () => {
    expect(clampDate('', TODAY)).toBe(TODAY);
    expect(clampDate(null, TODAY)).toBe(TODAY);
  });
});

describe('dateAccess', () => {
  const TODAY = '2026-11-06';
  const PAST = '2026-11-02';
  const FUTURE = '2026-11-20';

  it('lets an editable date open any past day and start a register', () => {
    expect(dateAccess({ day: PAST, today: TODAY, editable: true, hasRegister: false }))
      .toEqual({ ok: true, readOnly: false, mayBegin: true });
    expect(dateAccess({ day: TODAY, today: TODAY, editable: true, hasRegister: false }))
      .toEqual({ ok: true, readOnly: false, mayBegin: true });
  });

  it('opens today as normal when the date is fixed', () => {
    expect(dateAccess({ day: TODAY, today: TODAY, editable: false, hasRegister: false }))
      .toEqual({ ok: true, readOnly: false, mayBegin: true });
  });

  it('opens a past day read-only when the date is fixed and its register exists', () => {
    expect(dateAccess({ day: PAST, today: TODAY, editable: false, hasRegister: true }))
      .toEqual({ ok: true, readOnly: true, mayBegin: false });
  });

  it('refuses a past day with no register when the date is fixed', () => {
    const access = dateAccess({ day: PAST, today: TODAY, editable: false, hasRegister: false });
    expect(access.ok).toBe(false);
    expect(access.mayBegin).toBe(false);
    expect(access.message).toBe(NO_REGISTER_MESSAGE);
  });

  it('refuses a future day under either setting', () => {
    expect(dateAccess({ day: FUTURE, today: TODAY, editable: true, hasRegister: true }).ok).toBe(false);
    expect(dateAccess({ day: FUTURE, today: TODAY, editable: false, hasRegister: true }).ok).toBe(false);
  });
});
