// ⚠️ IMPORTED FOR ITS SIDE EFFECT, NOT ITS EXPORTS, AND IT MUST COME FIRST. `UserService` and the
// class services form an import cycle (user.service -> updates -> class-form.service ->
// user.service). Booting the graph from this spec instead of from `main.ts` evaluates
// `class-form.service` while `UserService` is still uninitialised, and Ivy's generated factory
// touches it at module scope: `Cannot access 'UserService' before initialization`. Pulling the app
// module in first reproduces the application's own evaluation order.
import '../../app.module';
import { TeachApiService } from './teach-api.service';

/**
 * The eval log's DESTINATION, and the one rule that governs writing it.
 *
 * ⚠️ WHY THIS FILE EXISTS. On 2026-08-15 a release logged both tablets out; the re-onboarding
 * devices rebuilt their databases from scratch, and every lookup `destinationClassFor` makes came
 * back empty for a while. It answered "she moved nobody" to each of them, `restampDestination`
 * wrote that answer, and six of six rows in the roster test group lost a real promotion —
 * permanently, silently, with no error anywhere. The moves survived only in the documents' own
 * revisions and in the placement log.
 *
 * The rule the tests below pin: **a restamp may CORRECT a destination and must never DOWNGRADE one
 * because a read came back empty.** "Computed: she did not move" and "could not compute" are
 * different answers and only the first may be written. Every read on this path fails soft — it
 * answers empty rather than throwing — so each one needs its own test.
 */

type Doc = any;

/** A student registration carrying an enrolment list, as the fold reads it. */
const studentDoc = (id: string, classIds: string[]): Doc =>
  ({ _id: id, classId: classIds });

/** One eval-log row, flat, as `getEvalLog` returns them. */
const logRow = (over: Doc = {}): Doc => Object.assign({
  _id: 'student-log_r1',
  studentId: 's1',
  curriculumId: 'form-awali',
  classId: 'class-awali',
  destinationCurriculumId: 'grp-herufi',
  destinationCurriculumLabel: '1 Herufi'
}, over);

/** The stored document behind that row — what a restamp actually rewrites. */
const logDoc = (over: Doc = {}): Doc => ({
  _id: 'student-log_r1',
  items: [{
    inputs: [
      { name: 'destinationCurriculumId', label: 'Destination Group Id', value: 'grp-herufi' },
      { name: 'destinationCurriculumLabel', label: 'Destination Group', value: '1 Herufi' }
    ]
  }]
});

interface RigOptions {
  /** classId -> groupNodeId. A class missing here reads as a class with no group. */
  groupOfClass?: { [classId: string]: string };
  /** groupNodeId -> its declared exclusive set, or null when none could be read. */
  setOfGroup?: { [groupNodeId: string]: any };
  /** groupNodeId -> the {id,label} `groupOfClass` should report for a class in it. */
  subjects?: { [classId: string]: { id: string, label: string } };
  /** What the fold answers. Omit to let the REAL fold run over the placement index. */
  currentClassIds?: string[];
  /** Placement rows for the real fold. */
  placementRows?: Doc[];
  /** Make the placement read FAIL the way a missing design document does. */
  placementReadFails?: boolean;
  rows?: Doc[];
  stored?: Doc;
}

/**
 * The service with only the seams these tests exercise. Constructed directly rather than through
 * TestBed: the constructor takes seven plain dependencies and this path touches one of them.
 */
const rig = (options: RigOptions = {}) => {
  const saved: Doc[] = [];
  const stored = options.stored || logDoc();

  const dashboard: any = {
    getValue: (field: string, doc: Doc) => (doc || {})[field],
    getDoc: async (id: string) => {
      if (id === stored._id) { return JSON.parse(JSON.stringify(stored)); }
      throw new Error('not found: ' + id);
    },
    saveDoc: async (doc: Doc) => { saved.push(doc); return doc; },
    exclusiveSetOf: async (groupNodeId: string) => (options.setOfGroup || {})[groupNodeId] || null,
    getUserDB: async () => ({ info: async () => ({ update_seq: 1 }) })
  };

  const service: any = new TeachApiService(
    dashboard, null as any, null as any, null as any, null as any, null as any, null as any
  );

  service.getClassDoc = async (classId: string) => {
    const groupNodeId = (options.groupOfClass || {})[classId];
    return groupNodeId ? { _id: classId, groupNodeId } : { _id: classId };
  };
  service.listSubjects = async (classId: string) => {
    const subject = (options.subjects || {})[classId];
    return subject ? [subject] : [];
  };
  service.getEvalLog = async () => (options.rows || [logRow()]);

  // The placement plumbing is ALWAYS stubbed, even when the fold itself is overridden: the write path
  // asks whether the moves are readable before it trusts any answer, so a test that left this to the
  // real code would pass for the wrong reason.
  service.placementIndexFromView = async () => null;
  service.getPlacementLog = async () => {
    if (options.placementReadFails) {
      // Exactly what `getPlacementLog` does when the design document is missing or rebuilding: it
      // records the failure and answers with an empty list.
      service.placementReadFailure = 'missing design doc';
      return [];
    }
    service.placementReadFailure = null;
    return options.placementRows || [];
  };

  if (options.currentClassIds) {
    service.currentClassIds = async () => options.currentClassIds;
  }

  return { service, saved, stored };
};

/** The destination inputs a restamp would have written, or null if it wrote nothing. */
const writtenDestination = (saved: Doc[]) => {
  if (!saved.length) { return null; }
  const inputs = saved[saved.length - 1].items[0].inputs;
  const find = (name: string) => (inputs.find((i: any) => i.name === name) || {}).value;
  return { id: find('destinationCurriculumId'), label: find('destinationCurriculumLabel') };
};

const LADDER = { setOfGroup: { 'grp-awali': { key: 'levels' }, 'grp-herufi': { key: 'levels' } } };

describe('restampDestination — a read that came back empty must not erase a move', () => {

  /**
   * The failure exactly as it happened. A re-onboarded device holds no enrolment for the child yet,
   * so the fold answers with nothing — which is the signature of a database still repopulating, not
   * of a child who stayed where she was.
   */
  it('leaves the row alone when the fold returns no classes', async () => {
    const { service, saved } = rig(Object.assign({
      currentClassIds: [],
      groupOfClass: { 'class-awali': 'grp-awali' },
      subjects: { 'class-awali': { id: 'grp-awali', label: 'Awali Silabi' } }
    }, LADDER));
    await service.restampDestination(studentDoc('s1', []));
    expect(writtenDestination(saved)).toBeNull();
  });

  /**
   * `groupNodeIdOf` swallows its error and answers `''`, so a full map of empty strings looks like a
   * successful lookup by size alone. If NOTHING she holds resolves to a group, the ladder was not
   * consulted — it was unreadable.
   */
  it('leaves the row alone when no held class resolves to a group', async () => {
    const { service, saved } = rig(Object.assign({
      currentClassIds: ['class-herufi'],
      groupOfClass: {},                       // every class document unreadable
      subjects: { 'class-awali': { id: 'grp-awali', label: 'Awali Silabi' } }
    }, LADDER));
    await service.restampDestination(studentDoc('s1', ['class-herufi']));
    expect(writtenDestination(saved)).toBeNull();
  });

  /**
   * `exclusiveSetOf` answers null when it cannot read the curriculum list, and `destinationInSet`
   * answers `''` for BOTH "she holds nothing else in this set" and "no set was declared". A missing
   * curriculum list is exactly when a ladder deployment would be told it has no ladder.
   */
  it('leaves the row alone when no exclusive set could be read', async () => {
    const { service, saved } = rig({
      currentClassIds: ['class-herufi'],
      groupOfClass: { 'class-awali': 'grp-awali', 'class-herufi': 'grp-herufi' },
      setOfGroup: {},                         // curriculum list unreadable
      subjects: { 'class-awali': { id: 'grp-awali', label: 'Awali Silabi' } }
    });
    await service.restampDestination(studentDoc('s1', ['class-herufi']));
    expect(writtenDestination(saved)).toBeNull();
  });

  /**
   * ⛔ THE HOLE THE 2026-08-15 FIX DID NOT CLOSE, one layer above it.
   *
   * `ensurePlacementIndex` answers with an EMPTY map when the placement read fails — a documented
   * failure on this project, because a missing or mid-rebuild `_design/tangy-class` kills both the
   * view and its fallback — and sets `placementIndexFailed`. `currentClassIds` does not consult that
   * flag: it sees an empty index and returns the child's stored `classId`, which is her PRE-MOVE
   * enrolment. That list is not empty, so every guard added by the fix passes, the fold answers
   * "she is in the class she was assessed in", and a real promotion is overwritten.
   *
   * This is the same defect through a different door — and it is the door that opens during
   * re-onboarding, which is the scenario that destroyed the data in the first place.
   */
  it('leaves the row alone when the placement log could not be read', async () => {
    const { service, saved } = rig(Object.assign({
      placementReadFails: true,
      groupOfClass: { 'class-awali': 'grp-awali', 'class-herufi': 'grp-herufi' },
      subjects: {
        'class-awali': { id: 'grp-awali', label: 'Awali Silabi' },
        'class-herufi': { id: 'grp-herufi', label: '1 Herufi' }
      }
    }, LADDER));
    // Her registration still says Awali: the move exists only as a placement row, and that is what
    // could not be read.
    await service.restampDestination(studentDoc('s1', ['class-awali']));
    expect(writtenDestination(saved)).toBeNull();
  });

  /**
   * ⚠️ THE TEST THAT STOPS THE GUARDS BECOMING A SWITCH-OFF. Every test above passes against a
   * method stubbed to answer "unknown" forever. This one fails against it: when the reads all
   * succeed and the child really has moved, the row must be corrected.
   */
  it('still corrects the destination when everything reads', async () => {
    const { service, saved } = rig(Object.assign({
      currentClassIds: ['class-herufi'],
      groupOfClass: { 'class-awali': 'grp-awali', 'class-herufi': 'grp-herufi' },
      subjects: {
        'class-awali': { id: 'grp-awali', label: 'Awali Silabi' },
        'class-herufi': { id: 'grp-herufi', label: '1 Herufi' }
      },
      rows: [logRow({ destinationCurriculumId: 'grp-awali', destinationCurriculumLabel: 'Awali Silabi' })],
      stored: {
        _id: 'student-log_r1',
        items: [{ inputs: [
          { name: 'destinationCurriculumId', label: 'Destination Group Id', value: 'grp-awali' },
          { name: 'destinationCurriculumLabel', label: 'Destination Group', value: 'Awali Silabi' }
        ] }]
      }
    }, LADDER));
    await service.restampDestination(studentDoc('s1', ['class-herufi']));
    expect(writtenDestination(saved)).toEqual({ id: 'grp-herufi', label: '1 Herufi' });
  });

  /** A row that already carries its destination is not rewritten — the restamp stays idempotent. */
  it('writes nothing when the row already carries the destination', async () => {
    const { service, saved } = rig(Object.assign({
      currentClassIds: ['class-herufi'],
      groupOfClass: { 'class-awali': 'grp-awali', 'class-herufi': 'grp-herufi' },
      subjects: {
        'class-awali': { id: 'grp-awali', label: 'Awali Silabi' },
        'class-herufi': { id: 'grp-herufi', label: '1 Herufi' }
      }
    }, LADDER));
    await service.restampDestination(studentDoc('s1', ['class-herufi']));
    expect(saved.length).toBe(0);
  });

  /** No assessed class on the row is nothing to scope by, and nothing to write. */
  it('leaves the row alone when the assessed class is blank', async () => {
    const { service, saved } = rig(Object.assign({
      currentClassIds: ['class-herufi'],
      groupOfClass: { 'class-herufi': 'grp-herufi' },
      subjects: {},
      rows: [logRow({ classId: '' })]
    }, LADDER));
    await service.restampDestination(studentDoc('s1', ['class-herufi']));
    expect(writtenDestination(saved)).toBeNull();
  });

  /**
   * Per-ladder, and the reason the destination is not simply "where the child is": a child taught
   * Maths and Language sits in two groups at once, and a Language row must never be stamped with
   * where Maths sent her.
   */
  it('does not stamp one ladder with another ladder’s destination', async () => {
    const { service, saved } = rig({
      currentClassIds: ['class-herufi', 'class-maths'],
      groupOfClass: {
        'class-awali': 'grp-awali', 'class-herufi': 'grp-herufi', 'class-maths': 'grp-maths'
      },
      setOfGroup: {
        'grp-awali': { key: 'levels' }, 'grp-herufi': { key: 'levels' }, 'grp-maths': { key: 'maths' }
      },
      subjects: {
        'class-awali': { id: 'grp-awali', label: 'Awali Silabi' },
        'class-herufi': { id: 'grp-herufi', label: '1 Herufi' },
        'class-maths': { id: 'grp-maths', label: 'Maths 1' }
      },
      rows: [logRow({
        _id: 'student-log_maths', curriculumId: 'form-maths', classId: 'class-maths',
        destinationCurriculumId: 'grp-maths', destinationCurriculumLabel: 'Maths 1'
      })],
      stored: {
        _id: 'student-log_maths',
        items: [{ inputs: [
          { name: 'destinationCurriculumId', label: 'Destination Group Id', value: 'grp-maths' },
          { name: 'destinationCurriculumLabel', label: 'Destination Group', value: 'Maths 1' }
        ] }]
      }
    });
    await service.restampDestination(studentDoc('s1', ['class-herufi', 'class-maths']));
    expect(saved.length).toBe(0);
  });
});

/**
 * The CREATE path keeps its fallback deliberately: a row being written for the first time has no
 * destination to lose, and `restampDestination` corrects it when the move lands. Guarding it the
 * same way would leave new rows with no destination at all.
 */
describe('destinationClassFor — the create path stays permissive', () => {
  it('answers unknown as null so a writer can skip, and a creator can fall back', async () => {
    const { service } = rig(Object.assign({
      currentClassIds: [],
      groupOfClass: { 'class-awali': 'grp-awali' }
    }, LADDER));
    const answer = await service.destinationClassFor(studentDoc('s1', []), 'class-awali');
    expect(answer).toBeNull();
    expect(answer || 'class-awali').toBe('class-awali');
  });

  it('answers the assessed class when the fold really says she did not move', async () => {
    const { service } = rig(Object.assign({
      currentClassIds: ['class-awali'],
      groupOfClass: { 'class-awali': 'grp-awali' }
    }, LADDER));
    expect(await service.destinationClassFor(studentDoc('s1', ['class-awali']), 'class-awali'))
      .toBe('class-awali');
  });
});

/**
 * `accessIdsForClasses` — the ONE rule for who may receive a class-scoped document (finding 66).
 *
 * ⚠️ WHY THIS FILE NOW COVERS IT. A class document carries TWO teacher lists and they mean different
 * things. `teacherProfileIds` is the roster's record of who was ASSIGNED, and it rightly keeps
 * naming a teacher after she leaves — it is history. `accessUserIds` is the server's answer to who
 * may receive the class TODAY: every reconciler computes `deactivatedTeacherIds` (archived union
 * blocked) and subtracts it, and `reconcileClassAccess` writes the result onto the class itself.
 *
 * This function read the first list. So the server removed a departed teacher and the next
 * assessment any colleague saved put her straight back — and because the device kept its own copy,
 * the next sync pushed her back over the server's correction too. Measured on the rig on 2026-08-29:
 * sixteen documents naming an archived AND blocked teacher, up from six, after two assessments.
 *
 * Neither half was untested. The reconcilers have their own suites and the client had these
 * destination tests; what nothing tested was that the two halves AGREE. That is the same seam
 * failure as the block/unblock work, and these tests exist to hold that seam.
 *
 * ⚠️ ABSENT IS NOT EMPTY, and the whole fix turns on it. A class whose `accessUserIds` has never
 * been written (the reconciler is newer than the data) must still fall back to `teacherProfileIds`,
 * or every co-teacher on an un-reconciled group silently stops receiving anything. A class whose
 * `accessUserIds` is present and EMPTY is the reconciler saying "nobody" — a closed or archived
 * class — and falling back there would re-admit everyone it just cleared.
 */
describe('accessIdsForClasses — the writer must agree with the reconciler', () => {
  const A = 'teacher-rehema';
  const B = 'teacher-sharifa';
  const GONE = 'teacher-amina-archived-and-blocked';

  /** Just the seams this rule touches: a class registry and the annotation read `describeClass` makes. */
  const accessRig = (classes: { [classId: string]: any }) => {
    const dashboard: any = {
      getValue: (field: string, doc: Doc) => (doc || {})[field],
      getGroupAnnotation: async () => ({ groupLabel: '' })
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    service.getClassDoc = async (classId: string) => classes[classId] || null;
    return service;
  };

  /** A class the reconciler has already recomputed: assigned three, delivering to two. */
  const RECONCILED = {
    'class-shared': { _id: 'class-shared', teacherProfileIds: [A, B, GONE], accessUserIds: [A, B] }
  };

  it('FINDING 66: does not stamp a teacher the reconciler removed from the class', async () => {
    const service = accessRig(RECONCILED);
    expect(await service.accessIdsForClasses('class-shared')).not.toContain(GONE);
  });

  // ADMIT CASE FIRST IN SPIRIT: a rule that returns nothing passes the assertion above and breaks
  // every co-teacher. The colleague must still be there.
  it('still stamps the colleague who does teach the class', async () => {
    const service = accessRig(RECONCILED);
    const access = await service.accessIdsForClasses('class-shared');
    expect(access).toContain(A);
    expect(access).toContain(B);
    expect(access.length).toBe(2);
  });

  it('falls back to the assigned teachers when the class was never reconciled', async () => {
    // ⚠️ NOT a nicety. `reconcileClassAccess` is newer than most data; a group that has not run it
    // has no `accessUserIds` on any class. Answering [] here would stop delivery for all of them.
    const service = accessRig({
      'class-old': { _id: 'class-old', teacherProfileIds: [A, B] }
    });
    const access = await service.accessIdsForClasses('class-old');
    expect(access).toContain(A);
    expect(access).toContain(B);
  });

  it('honours an EMPTY delivery list as the reconciler\'s answer, not as a missing one', async () => {
    // A closed or archived class is recomputed to nobody. Falling back to `teacherProfileIds` here
    // would re-admit exactly the people it just cleared.
    const service = accessRig({
      'class-closed': { _id: 'class-closed', teacherProfileIds: [A, B], accessUserIds: [] }
    });
    expect(await service.accessIdsForClasses('class-closed')).toEqual([]);
  });

  it('unions two classes and drops duplicates, mixing a reconciled class with an old one', async () => {
    const service = accessRig({
      'class-shared': RECONCILED['class-shared'],
      'class-old': { _id: 'class-old', teacherProfileIds: [B] }
    });
    const access = await service.accessIdsForClasses(['class-shared', 'class-old']);
    expect(access.length).toBe(2);
    expect(access).toContain(A);
    expect(access).toContain(B);
    expect(access).not.toContain(GONE);
  });

  it('answers empty for a class it cannot read, so the never-clobber guard still protects the doc', async () => {
    const service = accessRig({});
    expect(await service.accessIdsForClasses('class-missing')).toEqual([]);
  });

  it('stampClassAccess writes the reconciled list, not the assigned one', async () => {
    // The end-to-end shape of the finding: the document a teacher saves.
    const service = accessRig(RECONCILED);
    const doc: Doc = { _id: 'response-1', classId: 'class-shared' };
    await service.stampClassAccess(doc);
    expect(doc.accessUserIds).not.toContain(GONE);
    expect(doc.accessUserIds).toContain(A);
    expect(doc.accessUserIds).toContain(B);
  });

  it('stampClassAccess still refuses to clobber an existing list with nothing', async () => {
    const service = accessRig({});
    const doc: Doc = { _id: 'response-1', classId: 'class-missing', accessUserIds: [A, B] };
    await service.stampClassAccess(doc);
    expect(doc.accessUserIds).toEqual([A, B]);
  });
});

/**
 * `startEvalLog` — arming the eval log (finding 67).
 *
 * ⚠️ WHY THIS BLOCK EXISTS. The eval log is armed by a change feed, and the feed can only be opened
 * once the app config is loaded and the user's database exists. Neither is ready at boot on a fresh
 * install, so arming retried — ten times, three seconds apart, and then stopped for ever. Nothing
 * re-armed after that, and every failure path returns silently by design, so the session simply ran
 * with no eval log: a child assessed on a registration-created session was scored, counted in the
 * group report, and her own report said she had never been assessed. A sign-out and sign-in fixed
 * it and back-filled the missing row, which is what proved the arming, not the write, had failed.
 *
 * The tests below pin the two properties that failure needed: the retry must not expire, and the
 * chains it spawns must not multiply — one chain, the newest, and a logout ends it.
 */
describe('startEvalLog — arming must not expire, and must not multiply', () => {
  /** A user database that records every feed opened against it. */
  const readyDb = (changes: any[]) => ({
    changes: (opts: any) => { changes.push(opts); return { on: () => ({}), cancel: () => {} }; },
    allDocs: async () => ({ rows: [] })
  });

  /**
   * Everything `startEvalLog` touches, and nothing else. `db` is what `getUserDB` answers: the
   * string 'throws' to fail the way a logged-out session does, `null` to fail the way a device with
   * no app info does, or a function re-read on every attempt so a test can make it ready mid-chain.
   */
  const armRig = (options: { db?: any, evalLog?: boolean, config?: any } = {}) => {
    const changes: any[] = [];
    const answer = options.db === undefined ? readyDb(changes) : options.db;

    const dashboard: any = {
      getUserDB: async () => {
        const db = typeof answer === 'function' ? answer() : answer;
        if (db === 'throws') { throw new Error('no one is logged in'); }
        return db;
      },
      // Answering the backfill marker keeps the one-time backfill quiet; it is not what is under test.
      getDoc: async () => ({ _id: 'student-log-backfill-done' }),
      saveDoc: async (doc: Doc) => doc
    };
    const appConfigService: any = {
      getAppConfig: async () => {
        if (options.config === 'throws') { throw new Error('app-config.json not reachable'); }
        return options.config !== undefined
          ? options.config
          : { teachProperties: { evalLog: options.evalLog === false ? false : true } };
      }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, appConfigService, null as any, null as any, null as any
    );
    return { service, changes };
  };

  /** Scheduled retries, captured instead of run, so the chain can be stepped deterministically. */
  let timers: Array<{ fn: Function, delay: number }>;
  beforeEach(() => {
    timers = [];
    spyOn(window, 'setTimeout').and.callFake(((fn: any, delay: number) => {
      timers.push({ fn, delay });
      return 0;
    }) as any);
  });

  /** Run the retry that is waiting, the way the timer would. */
  const fireRetry = async () => {
    const next = timers.shift();
    if (next) { await next.fn(); }
  };

  it('FINDING 67: still retrying past the tenth attempt, where it used to give up for ever', async () => {
    const { service } = armRig({ db: 'throws' });
    await service.startEvalLog(10);
    expect(timers.length).toBe(1);
  });

  it('says so once when it passes that point, so the next occurrence is diagnosable', async () => {
    const warn = spyOn(console, 'warn');
    const { service } = armRig({ db: 'throws' });
    await service.startEvalLog(10);
    await service.startEvalLog(11, service.evalLogArmToken);
    expect(warn.calls.count()).toBe(1);
    expect(warn.calls.mostRecent().args[0]).toContain('getUserDB threw');
  });

  it('backs off, and the backoff is capped rather than growing without bound', async () => {
    const { service } = armRig({ db: 'throws' });
    await service.startEvalLog(0);
    expect(timers[0].delay).toBe(3000);
    timers = [];
    await service.startEvalLog(200);
    expect(timers[0].delay).toBe(30000);
  });

  // ADMIT CASE. A rule that only ever retries is indistinguishable from one that never arms at all.
  it('arms the feed when the database is there, and schedules nothing', async () => {
    const { service, changes } = armRig();
    await service.startEvalLog();
    expect(changes.length).toBe(1);
    expect(changes[0].since).toBe('now');
    expect(service.evalLogStarted).toBe(true);
    expect(timers.length).toBe(0);
  });

  it('arms on a later attempt once the database finally exists', async () => {
    const changes: any[] = [];
    let ready = false;
    const { service } = armRig({ db: () => (ready ? readyDb(changes) : null) });

    await service.startEvalLog();
    expect(changes.length).toBe(0);
    ready = true;
    await fireRetry();
    expect(changes.length).toBe(1);
    expect(service.evalLogStarted).toBe(true);
  });

  it('a fresh arm supersedes the sleeping chain, so only one feed is ever opened', async () => {
    // A login calls startEvalLog() while the boot chain is still retrying. Both would otherwise arm,
    // against two different user databases, and the older one would keep logging the wrong user.
    const changes: any[] = [];
    let ready = false;
    const { service } = armRig({ db: () => (ready ? readyDb(changes) : null) });

    await service.startEvalLog();          // boot: not ready, schedules a retry
    ready = true;
    await service.startEvalLog();          // login: arms immediately
    expect(changes.length).toBe(1);
    service.evalLogStarted = false;        // the stale chain must not re-arm even if the latch is clear
    await fireRetry();
    expect(changes.length).toBe(1);
  });

  it('a logout kills the sleeping chain instead of letting it arm on the next user', async () => {
    const changes: any[] = [];
    let ready = false;
    const { service } = armRig({ db: () => (ready ? readyDb(changes) : null) });

    await service.startEvalLog();
    service.stopEvalLog();
    ready = true;
    await fireRetry();
    expect(changes.length).toBe(0);
  });

  it('stops for good when the group opted out, which is an answer and not a race', async () => {
    const { service, changes } = armRig({ evalLog: false });
    await service.startEvalLog();
    expect(changes.length).toBe(0);
    expect(timers.length).toBe(0);
  });

  // `getAppConfig()` fetches app-config.json whole and caches it, so it either throws or answers
  // the complete file. A config with no `teachProperties` is therefore not "still loading": it is a
  // group that runs no Teach at all -- a coach group. Retrying there ran a timer every 30 s for the
  // whole session and warned "still not armed" on every coach tablet (seen 2026-09-25).
  it('stops for good on a group with no Teach, which is an answer and not a race', async () => {
    const { service, changes } = armRig({ config: {} });
    await service.startEvalLog();
    expect(changes.length).toBe(0);
    expect(timers.length).toBe(0);
  });

  it('retries when the config cannot be read yet, because that IS a race', async () => {
    const { service } = armRig({ config: 'throws' });
    await service.startEvalLog();
    expect(timers.length).toBe(1);
  });

  it('retries when the config answers nothing at all', async () => {
    const { service } = armRig({ config: null });
    await service.startEvalLog();
    expect(timers.length).toBe(1);
  });
});

/**
 * The one-time backfill's MARKER (findings 67 and 70).
 *
 * The backfill is what heals rows the live feed never wrote, and it runs once per device ever,
 * gated on a marker document. Devices that were in the field while the feed was silently unarmed
 * are therefore devices whose marker is already set: the healing pass has been spent, and a fix
 * to the writer does nothing for data already missed. Bumping the marker buys exactly one more
 * pass per device, ever -- the recurring cost is unchanged, which is why this is a rename and not
 * an ungating.
 *
 * Both directions are pinned. A pass that never runs and a pass that runs on every login are both
 * wrong, and only asserting the refusal cannot tell them apart.
 */
describe('backfillEvalLog -- the marker buys one more pass, not a pass on every login', () => {
  const rig = (present: string[]) => {
    const saved: Doc[] = [];
    const dashboard: any = {
      getDoc: async (id: string) => {
        if (present.indexOf(id) === -1) { throw new Error('missing'); }
        return { _id: id };
      },
      saveDoc: async (doc: Doc) => { saved.push(doc); return doc; }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    let ran = 0;
    service.ensureEnabledClasses = async () => { ran++; return []; };
    return { service, saved, ran: () => ran };
  };

  it('runs again on a device that only carries the ORIGINAL marker, and stamps the new one', async () => {
    const { service, saved, ran } = rig(['student-log-backfill-done']);
    await service.backfillEvalLog();
    expect(ran()).toBe(1);
    expect(saved.length).toBe(1);
    expect(saved[0]._id).toBe('student-log-backfill-done-v2');
  });

  it('runs on a device that has never back-filled at all', async () => {
    const { service, ran } = rig([]);
    await service.backfillEvalLog();
    expect(ran()).toBe(1);
  });

  // REFUSAL. Once the new marker is down it must not run again -- this is what keeps the recurring
  // cost of the bump at zero.
  it('does NOT run again once the new marker is down', async () => {
    const { service, saved, ran } = rig(['student-log-backfill-done', 'student-log-backfill-done-v2']);
    await service.backfillEvalLog();
    expect(ran()).toBe(0);
    expect(saved.length).toBe(0);
  });
});

/**
 * The eval-log write guard: stamp on CREATE, and otherwise only when the assessment itself changed.
 *
 * ⚠️ WHY THIS FILE GAINED A SECOND SUBJECT. The guard used to demand that the DELIVERY LIST match
 * too, so every device holding a row rewrote it whenever the server moved a class's `accessUserIds`.
 * A CouchDB conflict is a fork in the revision tree, not a disagreement about values: nothing compares
 * the bodies, so N devices produced N-1 identical branches each time. Measured on the rig on
 * 2026-08-30: 22 of 25 stamped rows were same-value forks, one row grew a fresh branch on EVERY sync
 * with its score unchanged, and a row the server had already resolved came back from the device
 * WITHOUT the `contestedBy` marker the reports read, because the rewrite is built from scratch.
 *
 * ⛔ The create case is asserted first and deliberately. A guard that skipped everything would pass
 * every churn test written here while leaving a new row with no delivery list, reaching nobody — that
 * is finding 67, and it is the failure this pair of tests exists to keep apart.
 */
describe('TeachApiService — the eval-log write guard', () => {

  const guard = (cur: any, ts: any): boolean =>
    (TeachApiService.prototype as any).evalLogRowIsCurrent.call({}, cur, ts);

  const stored = (over: any = {}): any =>
    Object.assign({ _id: 'student-log_r1', timestamp: 1000, _rev: '4-abc', accessUserIds: ['A', 'B'] }, over);

  // ── ADMIT: the row must still be written ──────────────────────────────────

  it('writes a row that does not exist yet, which is what stamps the delivery list', () => {
    expect(guard(null, 1000)).toBe(false);
    expect(guard(undefined, 1000)).toBe(false);
  });

  it('writes when the assessment changed, which is the only thing that should re-write a row', () => {
    expect(guard(stored({ timestamp: 900 }), 1000)).toBe(false);
  });

  it('writes a row that was never actually saved, so a failed save is retried', () => {
    expect(guard(stored({ _rev: undefined }), 1000)).toBe(false);
  });

  // ── REFUSE: the churn the guard exists to stop ────────────────────────────

  it('leaves the row alone when the same assessment is already stored', () => {
    expect(guard(stored(), 1000)).toBe(true);
  });

  it('leaves the row alone when ONLY the delivery list moved', () => {
    // The server owns that list (findings 75, 76) and restamps it in `reconcileAll`; a device that
    // copies it here buys nothing and pays one conflict branch per replica.
    expect(guard(stored({ accessUserIds: ['A', 'B', 'C'] }), 1000)).toBe(true);
    expect(guard(stored({ accessUserIds: [] }), 1000)).toBe(true);
    expect(guard(stored({ accessUserIds: undefined }), 1000)).toBe(true);
  });

  it('leaves alone a row the server has resolved and stamped, so the contest marker survives', () => {
    const resolved = stored({ contestedBy: [{ rev: '20-a3a7', percentage: 100 }], accessUserIds: ['A'] });
    expect(guard(resolved, 1000)).toBe(true);
  });
});

/**
 * Finding 82: when two re-assessments make two RESPONSES instead of two revisions, the eval-log row
 * must end up on the newer one.
 *
 * ⚠️ NEWEST-WINS ALREADY EXISTS AND CANNOT SEE THIS CASE. `resolveResponseConflicts` picks the newest
 * `tangerineModifiedOn` among the branches of ONE document, and the server's `eval-log-conflicts.js`
 * does the same for the log row. On the rig both re-assessments produced separate response documents
 * — `_conflicts: []` on both — so there was no revision contest anywhere for either rule to arbitrate.
 * Both responses flatten to the SAME row id, and the row simply kept whichever device wrote last: the
 * later assessment (`tangerineModifiedOn: 1788044860529`) lost to the earlier one (`...738987`) and
 * the child was graduated on the earlier marks.
 *
 * So the recency rule belongs here, in the one place that decides whether a row is overwritten — not
 * in a conflict resolver that is never handed the two documents.
 */
describe('TeachApiService — the eval-log row keeps the newer assessment (finding 82)', () => {

  const guard = (cur: any, ts: any): boolean =>
    (TeachApiService.prototype as any).evalLogRowIsCurrent.call({}, cur, ts);

  const stored = (over: any = {}): any =>
    Object.assign({ _id: 'student-log_r1', timestamp: 1000, _rev: '4-abc', accessUserIds: ['A'] }, over);

  // ADMIT FIRST. A guard that refused every overwrite would pass the refusal below and lose every
  // genuine re-assessment — the row would freeze on the first marks a child was ever given.
  it('overwrites when the incoming assessment is NEWER than the stored row', () => {
    expect(guard(stored({ timestamp: 1788044738987 }), 1788044860529)).toBe(false);
  });

  it('still writes a row that does not exist yet', () => {
    expect(guard(null, 500)).toBe(false);
  });

  // REFUSE. The write order is whatever the two devices happened to sync in; recency is not.
  it('leaves the row alone when the stored assessment is NEWER than the incoming one', () => {
    expect(guard(stored({ timestamp: 1788044860529 }), 1788044738987)).toBe(true);
  });

  // A row whose save never landed is still retried, even though the stored stamp reads newer —
  // without a `_rev` there is nothing on disk for recency to protect.
  it('retries an unsaved row regardless of its stamp', () => {
    expect(guard(stored({ timestamp: 2000, _rev: undefined }), 1000)).toBe(false);
  });

  // Only NUMBERS are compared. An ISO string sorts lexically and `'2026-...' > 1000` is false in
  // one direction and nonsense in the other; a row of unknown shape must fall back to "not current"
  // so the assessment is written rather than silently dropped.
  it('does not compare a non-numeric stamp', () => {
    expect(guard(stored({ timestamp: '2026-08-30T00:00:00.000Z' }), 1000)).toBe(false);
    expect(guard(stored({ timestamp: undefined }), 1000)).toBe(false);
  });
});

/**
 * Finding 90 — the eval-log row must be stamped from the response AS STORED.
 *
 * `ensureResponseAccess` saves a COPY of the response, and `UserDatabase.put` rewrites
 * `tangerineModifiedOn` to `Date.now()` on every local write. The object still in the caller's hand
 * therefore carries the time from BEFORE that write, and `logCurriculumResponse` took the row's
 * `timestamp` straight off it — giving the row a time no revision of the response has.
 *
 * That time is exactly the identity the server arbitrates on (`eval-log-conflicts.js`: the winning
 * row revision is the one whose `timestamp` matches the served response's `tangerineModifiedOn`).
 * With no match it falls through to newest-row, and newest-row is not the row belonging to the
 * response the server serves — so the report quoted one teacher while the marks underneath were
 * another's, with no way back once the losing branch was deleted.
 */
describe('ensureResponseAccess — the row must be logged from the stored revision (finding 90)', () => {

  const CLASS = 'class-shared';
  const RESPONSE = 'resp-fe073ac7';

  /** A device whose `put` re-stamps, like the real `UserDatabase.put`. */
  const rig = (held: any, classDoc: any) => {
    const store: any = { [RESPONSE]: JSON.parse(JSON.stringify(held)) };
    const dashboard: any = {
      getValue: (field: string, doc: Doc) => (doc || {})[field],
      getGroupAnnotation: async () => ({ groupLabel: '' }),
      getDoc: async (id: string) => {
        if (!store[id]) { throw new Error('missing'); }
        return JSON.parse(JSON.stringify(store[id]));
      },
      saveDoc: async (doc: any) => {
        // The one behaviour that matters here: a local write moves the clock.
        store[doc._id] = Object.assign({}, doc, { tangerineModifiedOn: 9000, _rev: '9-stored' });
        return { ok: true, id: doc._id, rev: '9-stored' };
      }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    service.getClassDoc = async () => classDoc;
    return { service, store };
  };

  const RECONCILED = {
    _id: CLASS, teacherProfileIds: ['teacher-a', 'teacher-b'], accessUserIds: ['teacher-a', 'teacher-b']
  };

  const heldResponse = (over: any = {}) => Object.assign({
    _id: RESPONSE, _rev: '6-held', classId: CLASS, tangerineModifiedOn: 3000
  }, over);

  it('REGRESSION: hands back the stored document, whose clock the write moved', async () => {
    const { service, store } = rig(heldResponse(), RECONCILED);
    const held = heldResponse();
    const out = await service.ensureResponseAccess(held, { classId: CLASS });
    expect(out).toBeTruthy();
    // The row is stamped from whatever this returns, so it must be the stored time and not the held
    // one. 3000 here is the bug: a row claiming to summarise a revision that no longer exists.
    expect(out.tangerineModifiedOn).toBe(9000);
    expect(out.tangerineModifiedOn).toBe(store[RESPONSE].tangerineModifiedOn);
    expect(held.tangerineModifiedOn).toBe(3000);
  });

  it('ADMIT CASE: writes nothing and answers null when the list is already right', async () => {
    // Nothing moved, so the caller's own copy is still true and must go on being used.
    const { service } = rig(heldResponse(), RECONCILED);
    const already = heldResponse({ accessUserIds: ['teacher-a', 'teacher-b'] });
    expect(await service.ensureResponseAccess(already, { classId: CLASS })).toBe(null);
  });

  it('ADMIT CASE: answers null rather than erasing a list when the class has no teachers yet', async () => {
    const { service } = rig(heldResponse(), { _id: CLASS, teacherProfileIds: [], accessUserIds: [] });
    expect(await service.ensureResponseAccess(heldResponse(), { classId: CLASS })).toBe(null);
  });

  it('ADMIT CASE: a response naming no class is left entirely alone', async () => {
    const { service } = rig(heldResponse(), RECONCILED);
    expect(await service.ensureResponseAccess({ _id: RESPONSE }, {})).toBe(null);
  });
});

/**
 * Finding 90, end to end — N teachers, every presentation order, one answer.
 *
 * The three properties that must hold however many teachers assessed one child on one subtask, and
 * whichever revision CouchDB happened to hand us as the winner:
 *
 *   1. the LAST assessment wins — recency is the ruling design, not the revision hash;
 *   2. the eval-log row states the score of the response AS STORED;
 *   3. the row's `timestamp` equals that stored response's `tangerineModifiedOn`, because that
 *      equality is the identity `eval-log-conflicts.js` arbitrates on. A row carrying a time no
 *      revision has falls through to newest-row on the server, and newest-row is not the row
 *      belonging to the response the server serves.
 *
 * Presentation order is varied deliberately: CouchDB's winner is an arbitrary revision, so a rule
 * that only works when it hands back the newest is not a rule.
 */
describe('handleEvalLogChange — N teachers on one subtask (finding 90)', () => {

  const RESPONSE = 'resp-child-1';
  const CLASS = 'class-shared';
  const CURRICULUM = 'silabi';
  const SUBTASK = 'section_dec_v1_1';
  const STUDENT = 'child-1';
  const LOG_ID = 'student-log_' + STUDENT + '_' + CURRICULUM + '_' + SUBTASK;

  /** One teacher's revision of the SHARED response document. */
  const revisionOf = (rev: string, at: number, score: number) => ({
    _id: RESPONSE, _rev: rev,
    collection: 'TangyFormResponse',
    form: { id: CURRICULUM },
    classId: CLASS,
    tangerineModifiedOn: at,
    metadata: { studentRegistrationDoc: { id: STUDENT, classId: CLASS } },
    items: [{ id: SUBTASK, inputs: [{ name: 'score', value: score }] }]
  });

  const scoreOf = (doc: any) => {
    const inputs = ((doc.items || [])[0] || {}).inputs || [];
    const found = inputs.find((i: any) => i && i.name === 'score');
    return found ? found.value : null;
  };

  /**
   * A device holding `revisions` of one response, presented with `servedIndex` as CouchDB's winner.
   * `saveDoc` re-stamps the clock exactly as `UserDatabase.put` does — that re-stamp is the finding.
   */
  const rig = (revisions: any[], servedIndex: number) => {
    let clock = 100000;
    const store: any = {};
    const byRev: any = {};
    for (const r of revisions) { byRev[r._rev] = JSON.parse(JSON.stringify(r)); }
    const served = JSON.parse(JSON.stringify(revisions[servedIndex]));
    served._conflicts = revisions.filter((_, i) => i !== servedIndex).map(r => r._rev);
    store[RESPONSE] = JSON.parse(JSON.stringify(served));
    store[STUDENT] = { _id: STUDENT };

    const db: any = {
      get: async (id: string, opts: any) => {
        if (opts && opts.rev) {
          if (!byRev[opts.rev]) { throw new Error('missing'); }
          return JSON.parse(JSON.stringify(byRev[opts.rev]));
        }
        return JSON.parse(JSON.stringify(store[id]));
      },
      remove: async (id: string, rev: string) => { delete byRev[rev]; return { ok: true }; }
    };
    const dashboard: any = {
      getUserDB: async () => db,
      getValue: (field: string, doc: Doc) => (doc || {})[field],
      getGroupAnnotation: async () => ({ groupLabel: '' }),
      getDoc: async (id: string) => {
        if (!store[id]) { throw new Error('missing'); }
        return JSON.parse(JSON.stringify(store[id]));
      },
      saveDoc: async (doc: any) => {
        const next = Object.assign({}, doc, { tangerineModifiedOn: ++clock, lastModified: clock });
        delete next._conflicts;
        next._rev = String(clock) + '-stored';
        store[doc._id] = JSON.parse(JSON.stringify(next));
        return { ok: true, id: doc._id, rev: next._rev };
      }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    // Only the seams this path needs; the scoring engine and the curriculum form list are not
    // what is under test here — the row's agreement with the stored response is.
    service.evalLogClsCache.set(CURRICULUM, []);
    service.transformResultSet = async (rows: any[]) =>
      [{ formId: SUBTASK, formTitle: 'Subtask', score: scoreOf(rows[0].doc) }];
    service.clean = (d: any) => d;
    service.getClassDoc = async () => ({ _id: CLASS, teacherProfileIds: ['t-a'], accessUserIds: ['t-a'] });
    service.getClassLabel = () => 'Darasa';
    service.getGradeId = () => 'grade2';
    service.getGradeLabel = () => 'Grade 2';
    service.destinationClassFor = async () => CLASS;
    service.groupOfClass = async () => ({ id: CURRICULUM, label: 'Silabi' });
    service.accessIdsForClasses = async () => ['t-a'];
    return { service, store, served };
  };

  /** The row as stored, read the way every reader reads it. */
  const rowValue = (store: any, name: string) => {
    const inputs = (((store[LOG_ID] || {}).items || [])[0] || {}).inputs || [];
    const found = inputs.find((i: any) => i && i.name === name);
    return found ? found.value : undefined;
  };

  // Teacher n assessed at time n*1000 and scored n*11 — so "the last teacher" and "the highest
  // score" are the same fact and a wrong winner is unambiguous.
  const teachers = (n: number) =>
    Array.from({ length: n }, (_, i) => revisionOf(String(i + 3) + '-rev' + i, (i + 1) * 1000, (i + 1) * 11));

  for (let n = 1; n <= 5; n++) {
    for (let served = 0; served < n; served++) {
      it('with ' + n + ' teacher(s), CouchDB serving revision ' + served + ': last assessment wins and the row agrees', async () => {
        const revisions = teachers(n);
        const { service, store } = rig(revisions, served);
        await service.handleEvalLogChange(JSON.parse(JSON.stringify(
          Object.assign({}, revisions[served], {
            _conflicts: revisions.filter((_, i) => i !== served).map(r => r._rev)
          })
        )));

        const stored = store[RESPONSE];
        // 1. the LAST assessment wins, whatever revision was served
        expect(scoreOf(stored)).toBe(n * 11);
        // 2. the row states the score of the response as stored
        expect(rowValue(store, 'score')).toBe(scoreOf(stored));
        // 3. and carries the identity the server arbitrates on
        expect(store[LOG_ID].timestamp).toBe(stored.tangerineModifiedOn);
        expect(rowValue(store, 'sourceResponseId')).toBe(RESPONSE);
      });
    }
  }

  it('DISTINCT SUBTASKS are unioned, never arbitrated — recency decides only a contested answer', async () => {
    // Not a bite test: this passes with or without the recency fix, and that is the point. Two
    // teachers of one class assess DIFFERENT subtasks of the same child, so most revisions do not
    // collide at all; promoting the newest must not drop work the other one recorded.
    const a = revisionOf('3-a', 1000, 11);
    const b = revisionOf('4-b', 2000, 22);
    b.items = [{ id: 'section_dec_v1_2', inputs: [{ name: 'score', value: 22 }] }];
    const { service, store } = rig([a, b], 0);
    await service.handleEvalLogChange(Object.assign({}, a, { _conflicts: ['4-b'] }));
    const ids = (store[RESPONSE].items || []).map((i: any) => i.id).sort();
    expect(ids).toEqual([SUBTASK, 'section_dec_v1_2']);
  });
});


/**
 * THE SWEEP'S CAP IS A CEILING, NOT A PAUSE — unless the cursor survives the run.
 *
 * `sweepEvalLogConflicts` reads at most PAGE * MAX_PAGES documents and then stops with a warning.
 * Paging WITHIN a run is correct (planConflictPage owns it and is tested). What was missing is that
 * every run restarted at `startkey: null`, so on a database larger than the cap the same first
 * 10,000 documents were re-read forever and a conflict past them was never merged on that tablet —
 * not slowly, never. The owner accepted eventual resolution; eventual is what these pin.
 */
describe('TeachApiService conflict sweep resumes where it stopped', () => {
  const CURSOR = 'student-log-conflict-cursor';
  const docId = (n: number) => 'doc-' + String(n + 1000000).slice(1);

  /** A database of `total` conflicted documents, served in key order like CouchDB's allDocs. */
  const sweepRig = (total: number) => {
    const store: any = {};
    const startkeys: any[] = [];
    const db: any = {
      allDocs: async (opts: any) => {
        startkeys.push(opts.startkey === undefined ? null : opts.startkey);
        const from = opts.startkey ? Number(String(opts.startkey).slice(4)) : 0;
        const rows = [];
        for (let n = from; n < Math.min(total, from + opts.limit); n++) {
          rows.push({ id: docId(n), key: docId(n), doc: { _id: docId(n), _conflicts: ['1-losing'] } });
        }
        return { rows };
      }
    };
    const dashboard: any = {
      getUserDB: async () => db,
      getDoc: async (id: string) => {
        if (!store[id]) { throw new Error('missing'); }
        return JSON.parse(JSON.stringify(store[id]));
      },
      saveDoc: async (doc: any) => {
        store[doc._id] = JSON.parse(JSON.stringify(doc));
        return { ok: true, id: doc._id, rev: '1-saved' };
      }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    // The merge itself is tested above; what is under test here is which documents it is offered.
    service.handleEvalLogChange = async () => {};
    return { service, store, startkeys };
  };

  it('persists a cursor when it stops at the cap, and the next run starts there', async () => {
    const { service, store, startkeys } = sweepRig(10500);

    await service.sweepEvalLogConflicts();
    expect(startkeys[0]).toBeNull();
    const saved = store[CURSOR] && store[CURSOR].startkey;
    expect(saved).toBe(docId(10000));

    startkeys.length = 0;
    await service.sweepEvalLogConflicts();
    // THE POINT: the second run does not re-read document 1.
    expect(startkeys[0]).toBe(docId(10000));
  });

  it('clears the cursor when it reaches the end, so the next run starts over', async () => {
    // ADMIT CASE. A tablet under the cap must not be left with a cursor pinning it past its own
    // data — that would be a worse bug than the one being fixed, and silent in the same way.
    const { service, store, startkeys } = sweepRig(300);
    await service.sweepEvalLogConflicts();
    expect(startkeys[0]).toBeNull();
    expect(store[CURSOR].startkey).toBeNull();

    startkeys.length = 0;
    await service.sweepEvalLogConflicts();
    expect(startkeys[0]).toBeNull();
  });

  it('recovers when the stored cursor is past the end of the database', async () => {
    // Documents get deleted and databases get rebuilt. A cursor that no longer resolves returns an
    // empty page, which is the last page, which clears it — self-healing rather than stuck.
    const { service, store, startkeys } = sweepRig(300);
    store[CURSOR] = { _id: CURSOR, startkey: docId(9999) };
    await service.sweepEvalLogConflicts();
    expect(startkeys[0]).toBe(docId(9999));
    expect(store[CURSOR].startkey).toBeNull();
  });
});


/**
 * THE USAGE-LOG ID MUST NOT BORROW ITS UNIQUENESS FROM AN IDENTITY.
 *
 * It was `usage-log_<type>_<deviceId>_<startedAt>_<usageSeq>`, and `usageSeq` restarts at 1 on every app
 * start. That is unique per device -- and every APK in the field reported the same device id, so 821
 * tablets shared one namespace and forked these rows at generation 1. Measured on SEF prod: 6,524 of
 * 6,863 conflicted documents were usage-log.
 *
 * The device id fix stops that. This is the second lock: an id's uniqueness should not depend on a value
 * nothing guarantees to be unique. Identity is already on the row, as `deviceId`/`userId`/`username`
 * inputs, which is where it belongs.
 */
describe('TeachApiService usage-log id is unique without borrowing an identity', () => {
  const rig = () => {
    const saved: any[] = [];
    const dashboard: any = {
      getUserDB: async () => ({}),
      getDoc: async () => { throw new Error('missing'); },
      saveDoc: async (doc: any) => { saved.push(doc); return { ok: true, id: doc._id, rev: '1-x' }; }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    // Every APK in the field reported this. The id must survive it.
    service.usageIdentity = {
      username: 'teacher-a', userId: 'u-1', deviceId: 'device1', groupId: 'g-1',
      buildId: '', buildChannel: '', releaseUuid: '', tangerineVersion: '', versionTag: ''
    };
    return { service, saved };
  };

  it('does not put the device id in the id at all', async () => {
    const { service } = rig();
    const id = await service.logUsage({ type: 'session', startedAt: 1787405429260 });
    expect(id).not.toContain('device1');
  });

  it('two rows opened in the SAME millisecond get different ids', async () => {
    // THE BITE. Same millisecond, same identity, two fresh processes: under the old scheme both
    // minted `usage-log_session_device1_<ms>_1` and forked at generation 1.
    const a = rig();
    const b = rig();
    const ms = 1787405429260;
    const first = await a.service.logUsage({ type: 'session', startedAt: ms });
    const second = await b.service.logUsage({ type: 'session', startedAt: ms });
    expect(first).not.toBe(second);
  });

  it('keeps the prefix and the type, so a range scan by form still works', async () => {
    // ADMIT CASE. `usage-log_` prefix reads and the event type in the key are both relied on; a
    // uniqueness fix that broke them would trade one silent problem for another.
    const { service } = rig();
    const id = await service.logUsage({ type: 'report-view', startedAt: 1787405429260 });
    expect(id.indexOf('usage-log_report-view_')).toBe(0);
  });

  it('still patches in place when a caller passes back a docId', async () => {
    // ADMIT CASE. A session is opened, then closed by id. Minting a NEW id on the close would double
    // every session row instead of completing it.
    const { service, saved } = rig();
    const opened = await service.logUsage({ type: 'session', startedAt: 1787405429260 });
    const closed = await service.logUsage({ type: 'session', docId: opened, startedAt: 1787405429260, endedAt: 1787405449260 });
    expect(closed).toBe(opened);
    expect(saved.length).toBe(2);
    expect(saved[1]._id).toBe(opened);
  });
});

/**
 * An ARCHIVED child moved into a class by the placement log must not be added back to it.
 *
 * The class view already drops archived registrations, so an archived child never reaches the
 * fold as a view row. The placement log still names her class, which made her an "arriving" child,
 * and the arrivals were read by id with no archive test: she came back on the class list, the
 * All-students list and every report built from `listStudents`, and on the counts built from
 * `listStudentIds`. Rig, 2026-11-13: two archived children still listed after the tablet pulled
 * their archived revisions.
 */
describe('applyPlacements — an archived child placed in a class stays off it', () => {
  const placedRow = (studentId: string) => ({
    _id: 'placement_' + studentId, studentId, toClassId: 'class-b', fromClassId: 'class-a',
    groupNodeId: 'grp-b', at: 10
  });
  const docs: { [id: string]: Doc } = {
    'kept': { _id: 'kept', classId: 'class-a' },
    'gone-archive': { _id: 'gone-archive', classId: 'class-a', archive: true },
    'gone-archived': { _id: 'gone-archived', classId: 'class-a', archived: true }
  };
  const placedRig = () => {
    const dashboard: any = {
      exclusiveSetOf: async () => null,
      getUserDB: async () => ({
        allDocs: async ({ keys }: any) => ({
          rows: keys.map((key: string) => docs[key] ? { id: key, key, doc: docs[key] } : { key, error: 'not_found' })
        })
      })
    };
    const classForm: any = { getResponse: async (id: string) => docs[id] || null };
    const service: any = new TeachApiService(
      dashboard, classForm, null as any, null as any, null as any, null as any, null as any
    );
    const index = new Map<string, any>();
    for (const id of Object.keys(docs)) { index.set(id + '::grp-b', placedRow(id)); }
    service.ensurePlacementIndex = async () => index;
    service.groupNodeIdOf = async () => 'grp-b';
    service.originGroups = async () => new Map([['class-a', 'grp-a']]);
    return service;
  };

  it('the roster path adds only the unarchived arrival', async () => {
    const out = await placedRig().applyPlacements('class-b', []);
    expect(out.map((r: any) => r.id)).toEqual(['kept']);
  });

  it('the count path adds only the unarchived arrival', async () => {
    const out = await placedRig().applyPlacements('class-b', [], { idsOnly: true });
    expect(out.map((r: any) => r.id)).toEqual(['kept']);
  });
});

/**
 * The return reason is stamped on past registers read when Present was tapped. The dialog may sit
 * open for minutes; a co-teacher's sync or another save can change those registers meanwhile. The
 * stamp must land on the STORED register, not on the copy read at tap time (architect review 11-26).
 */
describe('saveReturnReason — stamps the stored register, not the copy read at tap time', () => {
  it('keeps a change made to the register after the tap', async () => {
    const stored: any = { _id: 'att-1', _rev: '2-b', reportDate: '2026-11-24',
      attendanceList: [{ id: 'a', status: '2', absent: true }, { id: 'b', status: '1', absent: false }] };
    const saved: any[] = [];
    const dashboard: any = {
      getDoc: async (id: string) => JSON.parse(JSON.stringify(stored)),
      saveDoc: async (doc: any) => { saved.push(JSON.parse(JSON.stringify(doc))); return { ok: true }; }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    service.stampClassAccess = async () => {};
    // Read at tap time: b was still absent then.
    const run = [{ _id: 'att-1', _rev: '1-a', reportDate: '2026-11-24',
      attendanceList: [{ id: 'a', status: '2', absent: true }, { id: 'b', status: '2', absent: true }] }];
    await service.saveReturnReason(run, 'a', 'absence_reason', 'health');
    expect(saved.length).toBe(1);
    expect(saved[0].attendanceList).toEqual([
      { id: 'a', status: '2', absent: true, absence_reason: 'health' },
      { id: 'b', status: '1', absent: false }
    ]);
  });
  it('skips a register that no longer exists', async () => {
    const saved: any[] = [];
    const dashboard: any = {
      getDoc: async () => { const e: any = new Error('missing'); e.status = 404; throw e; },
      saveDoc: async (doc: any) => { saved.push(doc); return { ok: true }; }
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    service.stampClassAccess = async () => {};
    await service.saveReturnReason([{ _id: 'gone', reportDate: '2026-11-24', attendanceList: [{ id: 'a', absent: true }] }],
      'a', 'absence_reason', 'health');
    expect(saved.length).toBe(0);
  });
});

/**
 * getReturnRuns — the "Add reason" link needs each learner's missed run when the register opens.
 * One read of the registers serves the whole class, not one read per learner.
 */
describe('getReturnRuns — every learner\'s missed run from one read', () => {
  it('returns each learner\'s run and reads the registers once', async () => {
    let reads = 0;
    const regs = [
      { reportDate: '2026-11-23', attendanceList: [{ id: 'a', status: '2', absent: true }, { id: 'b', status: '2', absent: true }] },
      { reportDate: '2026-11-24', attendanceList: [{ id: 'a', status: '2', absent: true }, { id: 'b', status: '1', absent: false }] },
    ];
    const dashboard: any = {
      getValue: () => false,
      searchDocs: async () => { reads++; return regs.map(doc => ({ doc })); },
    };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    service.getClassDoc = async () => ({ metadata: {} });
    service.curriculumObj = async () => ({ name: 'k' });
    const runs = await service.getReturnRuns('c', 'k', ['a', 'b', 'z'], '2026-11-25');
    expect(reads).toBe(1);
    expect(runs.a.map((d: any) => d.reportDate)).toEqual(['2026-11-23', '2026-11-24']);
    expect(runs.b).toEqual([]);
    expect(runs.z).toEqual([]);
  });
});

/**
 * Left early is not present: its own dot in the 30-day strip; only Present adds to the percentage.
 */
describe('attendanceHistory — Left early is not present', () => {
  it('gives Left early its own dot and leaves it out of the present count', async () => {
    const regs = [
      { reportDate: '2026-11-23', attendanceList: [{ id: 'a', status: '1', absent: false }] },
      { reportDate: '2026-11-24', attendanceList: [{ id: 'a', status: '3', absent: false }] },
      { reportDate: '2026-11-25', attendanceList: [{ id: 'a', status: '2', absent: true }] },
    ];
    const dashboard: any = { searchDocs: async () => regs.map(doc => ({ doc })) };
    const service: any = new TeachApiService(
      dashboard, null as any, null as any, null as any, null as any, null as any, null as any
    );
    const map = await service.attendanceHistory({}, 'k', null, [{ id: 'a' }]);
    expect(map.a.statusList.slice(-3)).toEqual(['present', 'left_early', 'absent']);
    expect(map.a.overallPercentage).toBe(33);
  });
});

/**
 * Leaving a class: a placement row out of the class with no destination, with a reason from the
 * group's `teachProperties.studentLeaveReasons` (default: Transferred). Undo is a row back in.
 * The effective date is the learner's last day in the class.
 */
describe('leaveClass / undoLeave / getLeave / leftOn — leaving a class on the placement log', () => {
  const rig = (opts: { group?: string, log?: any[], reasons?: any } = {}) => {
    const saved: any[] = [];
    const dashboard: any = { saveDoc: async (doc: any) => { saved.push(doc); return { ok: true }; } };
    const classForm: any = { getResponse: async () => null };
    const appConfig: any = { getAppConfig: async () => ({ teachProperties: opts.reasons ? { studentLeaveReasons: opts.reasons } : {} }) };
    const service: any = new TeachApiService(
      dashboard, classForm, null as any, appConfig, null as any, null as any, null as any
    );
    service.getUsageIdentity = async () => ({ userId: 'u-1', username: 't' });
    service.describeClass = async () => ({ classLabel: '', groupLabel: '' });
    service.accessIdsForClasses = async () => [];
    service.groupNodeIdOf = async () => opts.group || '';
    service.getPlacementLog = async () => opts.log || [];
    return { service, saved };
  };
  const input = (doc: any, name: string) =>
    (doc.items[0].inputs.find((i: any) => i.name === name) || {}).value;
  const reasons = [{ id: 'transferred', label: 'Transferred' }, { id: 'dropped', label: 'Dropped out' }];

  it('offers Transferred when the group lists no reasons', async () => {
    expect(await rig().service.getLeaveReasons()).toEqual([{ id: 'transferred', label: 'Transferred' }]);
  });

  it('offers the group\'s own reasons', async () => {
    expect(await rig({ reasons }).service.getLeaveReasons()).toEqual(reasons);
  });

  it('writes a row leaving the class for no class, with reason, date and note', async () => {
    const { service, saved } = rig({ group: 'grp-1', reasons });
    await service.leaveClass({ studentId: 's1', classId: 'c1', reason: 'dropped', effectiveDate: '2026-12-10', note: 'Moved away' });
    const doc = saved[0];
    expect(doc.type).toBe('placement-log');
    expect(doc.fromClassId).toBe('c1');
    expect(doc.toClassId).toBe('');
    expect(doc.groupNodeId).toBe('grp-1');
    expect(input(doc, 'reason')).toBe('dropped');
    expect(input(doc, 'effectiveDate')).toBe('2026-12-10');
    expect(input(doc, 'note')).toBe('Moved away');
  });

  it('keys the row on the class id when the class has no group', async () => {
    const { service, saved } = rig();
    await service.leaveClass({ studentId: 's1', classId: 'c1', reason: 'transferred', effectiveDate: '2026-12-10' });
    expect(saved[0].groupNodeId).toBe('c1');
  });

  it('refuses a reason the group does not list', async () => {
    const { service, saved } = rig({ reasons });
    let err: any = null;
    try { await service.leaveClass({ studentId: 's1', classId: 'c1', reason: 'expelled', effectiveDate: '2026-12-10' }); } catch (e) { err = e; }
    expect(err).not.toBeNull();
    expect(saved.length).toBe(0);
  });

  it('refuses a leave without a valid date', async () => {
    const { service, saved } = rig();
    let err: any = null;
    try { await service.leaveClass({ studentId: 's1', classId: 'c1', reason: 'transferred', effectiveDate: '10/12/2026' }); } catch (e) { err = e; }
    expect(err).not.toBeNull();
    expect(saved.length).toBe(0);
  });

  it('still refuses an ordinary move with no destination', async () => {
    const { service } = rig();
    let err: any = null;
    try { await service.logPlacement({ studentId: 's1', groupNodeId: 'g', fromClassId: 'c1', reason: 'transferred' }); } catch (e) { err = e; }
    expect(err).not.toBeNull();
  });

  it('undo writes a row back into the class', async () => {
    const { service, saved } = rig({ group: 'grp-1' });
    await service.undoLeave({ studentId: 's1', classId: 'c1' });
    expect(saved[0].toClassId).toBe('c1');
    expect(saved[0].fromClassId).toBe('');
    expect(saved[0].groupNodeId).toBe('grp-1');
    expect(input(saved[0], 'reason')).toBe('leave-undone');
  });

  it('getLeave reads the latest row for the class, and an undo clears it', async () => {
    const left = { _id: 'p1', at: 10, studentId: 's1', fromClassId: 'c1', toClassId: '', reason: 'dropped', effectiveDate: '2026-12-10', note: 'n' };
    const undo = { _id: 'p2', at: 20, studentId: 's1', fromClassId: '', toClassId: 'c1', reason: 'leave-undone' };
    expect(await rig({ log: [left], reasons }).service.getLeave('s1', 'c1'))
      .toEqual({ reason: 'dropped', label: 'Dropped out', effectiveDate: '2026-12-10', note: 'n' });
    expect(await rig({ log: [undo, left] }).service.getLeave('s1', 'c1')).toBeNull();
  });

  it('getLeave ignores a move to another class', async () => {
    const moved = { _id: 'p1', at: 10, studentId: 's1', fromClassId: 'c1', toClassId: 'c2', reason: '' };
    expect(await rig({ log: [moved] }).service.getLeave('s1', 'c1')).toBeNull();
  });

  it('leftOn lists learners whose last day is on or after the date', async () => {
    const log = [
      { _id: 'p1', at: 10, studentId: 's1', fromClassId: 'c1', toClassId: '', reason: 'dropped', effectiveDate: '2026-12-10' },
      { _id: 'p2', at: 11, studentId: 's2', fromClassId: 'c1', toClassId: '', reason: 'transferred', effectiveDate: '2026-12-05' },
    ];
    expect(await rig({ log }).service.leftOn('c1', '2026-12-10')).toEqual(['s1']);
    expect(await rig({ log }).service.leftOn('c1', '2026-12-11')).toEqual([]);
  });
});

describe('getAttendance — a learner who left stays on registers up to the last day', () => {
  const rig = (register: any) => {
    const dashboard: any = {
      getValue: () => '',
      getMyStudents: async () => [],
      generateSearchableId: () => ({ id: 'att-1', reportDate: '2026-12-17', grade: '' }),
      searchDocs: async () => (register ? [{ doc: register }] : []),
      getAttendanceList: async (students: any[], saved: any[]) =>
        (saved || []).concat(students.filter(s => !(saved || []).some((x: any) => x.id === s.id)).map(s => ({ id: s.id }))),
    };
    const classForm: any = { getResponse: async (id: string) => ({ _id: id }) };
    const appConfig: any = { getAppConfig: async () => ({}) };
    const service: any = new TeachApiService(
      dashboard, classForm, null as any, appConfig, null as any, null as any, null as any
    );
    service.getClassDoc = async () => ({});
    service.curriculumObj = async () => ({ name: 'att' });
    service.applyPlacements = async () => [];
    service.attendanceHistory = async () => ({});
    service.getAttendanceStatusConfig = async () => null;
    service.leftOn = async (_c: string, date: string) => (date <= '2026-12-10' ? ['s1'] : []);
    return service;
  };

  it('lists the learner on a new register dated on their last day', async () => {
    const out = await rig(null).getAttendance('c1', 'att', '2026-12-10');
    expect(out.list.map((s: any) => s.id)).toEqual(['s1']);
  });

  it('leaves them off a new register dated after their last day', async () => {
    const out = await rig(null).getAttendance('c1', 'att', '2026-12-11');
    expect(out.list.map((s: any) => s.id)).toEqual([]);
  });
});

describe('openStudentRecord — straight to editing, or to the leave dialog', () => {
  const rig = () => {
    const calls: any[] = [];
    const router: any = { navigate: async (cmds: any, extras: any) => { calls.push({ cmds, extras }); return true; } };
    const service: any = new TeachApiService(null as any, null as any, null as any, null as any, null as any, router, null as any);
    return { service, calls };
  };

  it('opens the record read-only when no action is named', async () => {
    const { service, calls } = rig();
    await service.openStudentRecord('c1', 's1');
    expect(calls[0].cmds).toEqual(['class-form']);
    expect(calls[0].extras.queryParams.viewRecord).toBe(true);
    expect(calls[0].extras.queryParams.open).toBeUndefined();
  });

  it('passes edit and transfer through to the record page', async () => {
    const { service, calls } = rig();
    await service.openStudentRecord('c1', 's1', 'edit');
    await service.openStudentRecord('c1', 's1', 'transfer');
    expect(calls.map(c => c.extras.queryParams.open)).toEqual(['edit', 'transfer']);
    expect(calls[1].extras.queryParams.studentId).toBe('s1');
  });
});
