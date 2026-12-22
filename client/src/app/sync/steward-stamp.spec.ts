import { formSelectedLocation, collectedAtFor, isStampable, stampFor } from './steward-stamp';

/**
 * Where a record belongs vs where it came from (`collectedAt`): these must never collapse into one value,
 * or the "records collected here" pull axis selects on the collector's posting.
 */

const STEWARD = { Region: 'TZ54', District: 'TZ540112', School: '12210518' };

const locationInput = (value: any) => ({ name: 'location', type: 'tangy-location', value });
const doc = (over: any = {}) => Object.assign({ _id: 'r1', form: { id: 'attendance' } }, over);

describe('formSelectedLocation', () => {
  it('reads the full ancestor path a location input stores', () => {
    expect(formSelectedLocation(doc({
      items: [{ inputs: [locationInput([
        { level: 'Region', value: 'TZ54' },
        { level: 'District', value: 'TZ540188' },
        { level: 'School', value: '99999999' }
      ])] }]
    }))).toEqual({ Region: 'TZ54', District: 'TZ540188', School: '99999999' });
  });

  /** "Did not ask" and "asked and got nothing" must not read alike — only the first may fall back. */
  it('answers null when the form has no location input', () => {
    expect(formSelectedLocation(doc({ items: [{ inputs: [{ name: 'age', value: 7 }] }] }))).toBeNull();
    expect(formSelectedLocation(doc())).toBeNull();
  });

  it('answers null when the only location input is unanswered', () => {
    expect(formSelectedLocation(doc({ items: [{ inputs: [locationInput([])] }] }))).toBeNull();
    expect(formSelectedLocation(doc({ items: [{ inputs: [locationInput(null)] }] }))).toBeNull();
  });

  /** THE FIRST ONE WINS — never a merge across inputs, which would invent a place nobody chose. */
  it('takes the FIRST answered location when a form carries several', () => {
    expect(formSelectedLocation(doc({
      items: [
        { inputs: [locationInput([{ level: 'School', value: 'FIRST' }])] },
        { inputs: [locationInput([{ level: 'School', value: 'SECOND' }])] }
      ]
    }))).toEqual({ School: 'FIRST' });
  });

  /**
   * A blank input is not an answer, so it is skipped rather than treated as "the first". Falling
   * back to the steward while an answered input sits further down the form would throw away the one
   * thing the collector actually told us.
   */
  it('skips a blank input and takes the first ANSWERED one', () => {
    expect(formSelectedLocation(doc({
      items: [
        { inputs: [locationInput([])] },
        { inputs: [locationInput([{ level: 'School', value: 'SECOND' }])] }
      ]
    }))).toEqual({ School: 'SECOND' });
  });

  it('ignores nodes missing a level or a value', () => {
    expect(formSelectedLocation(doc({
      items: [{ inputs: [locationInput([
        { level: 'Region', value: 'TZ54' }, { level: 'District' }, { value: 'orphan' }
      ])] }]
    }))).toEqual({ Region: 'TZ54' });
  });
});

describe('collectedAtFor', () => {
  it('is what the form asked for when the form asks', () => {
    expect(collectedAtFor(doc({
      items: [{ inputs: [locationInput([{ level: 'School', value: '99999999' }])] }]
    }), STEWARD)).toEqual({ School: '99999999' });
  });

  /** The fallback preserves every existing record's meaning: this is what the field used to hold. */
  it('falls back to the steward location when the form asks for none', () => {
    expect(collectedAtFor(doc(), STEWARD)).toEqual(STEWARD);
  });

  it('answers null when the form asks for none and the steward has no location', () => {
    expect(collectedAtFor(doc(), {})).toBeNull();
  });

  /** The whole point: a teacher posted to one district collecting in another. */
  it('differs from the steward location when the collector works away from their posting', () => {
    const away = collectedAtFor(doc({
      items: [{ inputs: [locationInput([{ level: 'District', value: 'ELSEWHERE' }])] }]
    }), STEWARD);
    expect(away).not.toEqual(STEWARD);
    expect(away).toEqual({ District: 'ELSEWHERE' });
  });
});

describe('isStampable', () => {
  /**
   * THE REGRESSION THAT MATTERS. These carry no `couchdbSyncSettings` on SEF, and the old gate
   * read exactly that field — so a register written on a tablet had no location, no author and no
   * provenance, while the logs beside it had all three.
   */
  it('stamps the class registers, which carry no sync settings', () => {
    ['attendance', 'scores', 'form-internal-behaviour', 'behavior'].forEach(id => {
      expect(isStampable(doc({ form: { id } }))).toBe(true);
    });
  });

  it('stamps the logs and ordinary assessments', () => {
    ['student-log', 'usage-log', 'placement-log', 'form-2e851d9a'].forEach(id => {
      expect(isStampable(doc({ form: { id } }))).toBe(true);
    });
  });

  /** The profile IS the identity, not something collected under it. */
  it('never stamps the user profile', () => {
    expect(isStampable(doc({ form: { id: 'user-profile' } }))).toBe(false);
  });

  it('ignores anything that is not a record', () => {
    expect(isStampable(null)).toBe(false);
    expect(isStampable({ _id: 'x' })).toBe(false);
    expect(isStampable({ _id: '_design/y', form: {} })).toBe(false);
  });

  /** The roster owns these; `isPushableDoc` and `_design/roster-guard` both refuse a device write. */
  it('never stamps a roster-owned record', () => {
    expect(isStampable(doc({ form: { id: 'class-registration' }, rosterOwned: true }))).toBe(false);
  });

  it('still stamps a record whose rosterOwned is false or absent', () => {
    expect(isStampable(doc({ rosterOwned: false }))).toBe(true);
    expect(isStampable(doc())).toBe(true);
  });

  /** Matches the test `isPushableDoc` applies: strict `=== true`, never a truthy value. */
  it('does not treat a truthy-but-not-true rosterOwned as roster-owned', () => {
    expect(isStampable(doc({ rosterOwned: 'yes' }))).toBe(true);
  });
});

describe('stampFor', () => {
  it('stamps location, author and provenance on a fresh record', () => {
    const next = stampFor(doc(), { stewardLocation: STEWARD, userId: 'u1' });
    expect(next.location).toEqual(STEWARD);
    expect(next.createdBy).toBe('u1');
    expect(next.collectedAt).toEqual(STEWARD);
  });

  /** Steward-authoritative: the assigned location wins over whatever the document says. */
  it('overwrites a location that disagrees with the assignment', () => {
    const next = stampFor(doc({ location: { School: 'STALE' } }), { stewardLocation: STEWARD, userId: 'u1' });
    expect(next.location).toEqual(STEWARD);
  });

  /** SET ONCE. The steward may move; where the data came from does not. */
  it('never rewrites an existing collectedAt', () => {
    const next = stampFor(
      doc({ collectedAt: { School: 'WHERE-IT-HAPPENED' }, location: { School: 'STALE' } }),
      { stewardLocation: STEWARD, userId: 'u1' }
    );
    expect(next.collectedAt).toEqual({ School: 'WHERE-IT-HAPPENED' });
    expect(next.location).toEqual(STEWARD);
  });

  /** `createdBy` is immutable provenance — the key own-record recovery is built on. */
  it('never rewrites an existing createdBy', () => {
    const next = stampFor(doc({ createdBy: 'someone-else' }), { stewardLocation: STEWARD, userId: 'u1' });
    expect(next.createdBy).toBe('someone-else');
  });

  it('records collectedAt from the form even when the steward is elsewhere', () => {
    const next = stampFor(doc({
      items: [{ inputs: [locationInput([{ level: 'School', value: 'VISITED' }])] }]
    }), { stewardLocation: STEWARD, userId: 'u1' });
    expect(next.collectedAt).toEqual({ School: 'VISITED' });
    expect(next.location).toEqual(STEWARD);
  });

  /** Nothing to change means no write: a `_rev` bump would re-push every record on every sync. */
  it('answers null when the record is already fully stamped', () => {
    expect(stampFor(
      doc({ location: { ...STEWARD }, createdBy: 'u1', collectedAt: { ...STEWARD } }),
      { stewardLocation: STEWARD, userId: 'u1' }
    )).toBeNull();
  });

  it('answers null for a document it must not stamp', () => {
    expect(stampFor(doc({ form: { id: 'user-profile' } }), { stewardLocation: STEWARD, userId: 'u1' })).toBeNull();
  });

  /** A user with no assigned location can still gain an author and a form-given provenance. */
  it('stamps what it can when the steward has no location', () => {
    const next = stampFor(doc({
      items: [{ inputs: [locationInput([{ level: 'School', value: 'VISITED' }])] }]
    }), { stewardLocation: {}, userId: 'u1' });
    expect(next.createdBy).toBe('u1');
    expect(next.collectedAt).toEqual({ School: 'VISITED' });
    expect(next.location).toBeUndefined();
  });

  it('answers null for a roster-owned class', () => {
    expect(stampFor(
      doc({ form: { id: 'class-registration' }, rosterOwned: true, createdBy: 'u1' }),
      { stewardLocation: STEWARD, userId: 'u1' }
    )).toBeNull();
  });

  it('does not mutate the document it was given', () => {
    const original = doc();
    stampFor(original, { stewardLocation: STEWARD, userId: 'u1' });
    expect(original.location).toBeUndefined();
    expect(original.createdBy).toBeUndefined();
  });
});
