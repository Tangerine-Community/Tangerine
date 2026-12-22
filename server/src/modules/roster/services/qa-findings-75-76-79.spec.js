/**
 * Mixed file: the 75 and 76 tests are regression tests of the corrected behaviour; the second 79 test is a
 * characterisation test (KNOWN GAP) asserting what the code does today, not the fixed behaviour.
 */

// Finding 79 drives the real `ensureTrust`, which reads and writes the server-only trust store. Same
// stand-in the store's own suite uses (`teacher-credentials.spec.js`) so the two cannot disagree.
const trustStore = new Map()
jest.mock('../../../routes/device-credential-issue.js', () => ({
  trustDocId: (userProfileId) => `user-trust:${userProfileId}`,
  ensureDevicesDb: async () => {},
  devicesDb: () => ({
    get: async (id) => {
      if (!trustStore.has(id)) throw Object.assign(new Error('missing'), { status: 404 })
      return JSON.parse(JSON.stringify(trustStore.get(id)))
    },
    put: async (doc) => { trustStore.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } }
  })
}))

const { importClasses } = require('./classes')
const { ensureTrust } = require('./teacher-credentials')
const { templateDocId } = require('./template-store')
const { SERVICE_ACCOUNT_ID } = require('./service-account')
const { reconcileGroup } = require('../../../access-user-ids/reconcile')
const {
  reconcileResponseAccess, reconcileStudentLogAccess
} = require('../../../access-user-ids/reconcile-responses')

const A = 'prof-rehema'
const B = 'prof-sharifa'
const C = 'prof-neema'

// ---------------------------------------------------------------------------------------------
// Finding 75 — which pass restamps what.
// ---------------------------------------------------------------------------------------------

/**
 * A group database holding one class, one enrolled child, one assessment and one eval-log row, all
 * stamped for the two teachers who were on the class when the work was done.
 */
const deliveryDb = (teacherProfileIds, stamped) => {
  const docs = [
    { _id: 'class-1', rosterClass: true, teacherProfileIds },
    { _id: A, rosterTeacher: true },
    { _id: B, rosterTeacher: true },
    { _id: C, rosterTeacher: true },
    {
      _id: 'kid-1',
      rosterStudentCore: true,
      accessUserIds: stamped.slice(),
      items: [{ inputs: [{ name: 'classId', value: ['class-1'] }] }]
    },
    {
      _id: 'assessment-1',
      collection: 'TangyFormResponse',
      classId: 'class-1',
      accessUserIds: stamped.slice()
    },
    {
      _id: 'evallog-1',
      collection: 'TangyFormResponse',
      type: 'student-log',
      form: { id: 'student-log' },
      studentId: 'kid-1',
      classId: 'class-1',
      accessUserIds: stamped.slice()
    }
  ]
  const store = new Map(docs.map(d => [d._id, JSON.parse(JSON.stringify(d))]))
  return {
    async find ({ selector }) {
      const key = Object.keys(selector)[0]
      return { docs: [...store.values()].filter(d => d[key] === selector[key]).map(d => JSON.parse(JSON.stringify(d))) }
    },
    async put (doc) { store.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } },
    read: id => store.get(id)
  }
}

// Everyone is trusted unless a test says otherwise; the trust cases pass their own sets.
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

describe('finding 75 — a teacher added to an existing class', () => {
  const noDefinitions = { userTrust: ANYONE, loadDefinitions: async () => [], write: true }

  it('ADMIT CASE: the cores-only pass DOES give her the children', async () => {
    const db = deliveryDb([A, B, C], [A, B])
    await reconcileGroup(db, noDefinitions)
    expect(db.read('kid-1').accessUserIds).toEqual([A, B, C].sort())
  })

  it('the cores-only pass leaves the assessment and the eval-log row on the OLD list', async () => {
    const db = deliveryDb([A, B, C], [A, B])
    await reconcileGroup(db, noDefinitions)
    // She has the child and none of the child's work: the defect is the caller that chose this pass,
    // which the fix must never let be selected again.
    expect(db.read('assessment-1').accessUserIds).toEqual([A, B])
    expect(db.read('evallog-1').accessUserIds).toEqual([A, B])
  })

  it('and ONLY the wide pass restamps them — these two steps are what the cores-only pass skips', async () => {
    const db = deliveryDb([A, B, C], [A, B])
    await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('assessment-1').accessUserIds).toEqual([A, B, C].sort())
    expect(db.read('evallog-1').accessUserIds).toEqual([A, B, C].sort())
  })
})

describe('finding 75 — which pass an import selects (the actual fix site)', () => {
  const { wideReconcileReason } = require('./after-import')

  it('REGRESSION: a run that only moved the TEACHER SET selects the wide pass', () => {
    // The whole finding in one assertion. Nothing changed status and nobody was enrolled, and this
    // used to return nothing, dropping the run to the cores-only reconcile.
    const reason = wideReconcileReason({ statusChanges: { total: 0 }, teacherChanges: { total: 1 } })
    expect(reason).toBeTruthy()
    expect(reason.key).toBe('becauseTeachersChanged')
    expect(reason.count).toBe(1)
  })

  it('a status change still wins, and still reports itself as one', () => {
    const reason = wideReconcileReason({ statusChanges: { total: 2 }, teacherChanges: { total: 1 } })
    expect(reason.key).toBe('becauseStatusChanged')
    expect(reason.count).toBe(2)
  })

  it('#67: a "replace" run that took a child OUT of a class selects the wide pass', () => {
    // Her assessments and registers carry their own accessUserIds. The cores-only pass would move the
    // child to her new teacher and leave her records flowing to the old one.
    const reason = wideReconcileReason({ statusChanges: { total: 0 }, teacherChanges: { total: 0 }, unenrolled: 3 })
    expect(reason).toBeTruthy()
    expect(reason.key).toBe('becauseUnenrolled')
    expect(reason.count).toBe(3)
  })

  it('ADMIT CASE: a run that moved neither selects NOTHING, so an idempotent re-run stays cheap', () => {
    // Every sync of every group pays for what this returns. A fix that always answered "wide" would
    // pass both tests above and put a full response scan on the hot path of every re-import.
    expect(wideReconcileReason({ statusChanges: { total: 0 }, teacherChanges: { total: 0 } })).toBe(null)
    expect(wideReconcileReason({})).toBe(null)
  })
})

// ---------------------------------------------------------------------------------------------
// Finding 76 — the class register re-admits a departed teacher.
// ---------------------------------------------------------------------------------------------

const CLASS_TEMPLATE = () => ({
  form: { id: 'class-registration' },
  items: [{
    id: 'class-registration',
    inputs: [
      { name: 'class_name', value: '', tagName: 'TANGY-INPUT' },
      { name: 'section', value: '', tagName: 'TANGY-INPUT' },
      { name: 'grade', value: '', tagName: 'TANGY-RADIO-BUTTONS' },
      { name: 'curriculum', value: [], tagName: 'TANGY-CHECKBOXES' },
      { name: 'grade_number', value: '', tagName: 'TANGY-SELECT' },
      { name: 'school_code', value: '', tagName: 'TANGY-INPUT' },
      { name: 'school_names', value: '', tagName: 'TANGY-INPUT' },
      { name: 'school_year', value: '', tagName: 'TANGY-INPUT' },
      { name: 'location', value: [], tagName: 'TANGY-LOCATION' }
    ]
  }]
})

const CURRICULUM = () => ({
  locationsLevels: ['Grade', 'Group', 'Subject'],
  locations: {
    grade2: {
      id: 'grade2',
      label: 'Grade 2',
      children: {
        'grade2-awali': {
          id: 'grade2-awali',
          label: 'Awali',
          children: { a: { id: 'a', label: 'Awali Silabi', formId: 'form-silabi', children: {} } }
        }
      }
    }
  }
})

const LOCATIONS = () => ({
  locationsLevels: ['District', 'School'],
  locations: {
    d1: {
      id: 'd1',
      label: 'Wete',
      children: { S1: { id: 'S1', label: 'Ambasha', children: {} }, S2: { id: 'S2', label: 'Bopwe 2', children: {} } }
    }
  }
})

const classFakeDb = (docs = []) => {
  const store = new Map(docs.map(d => [d._id, JSON.parse(JSON.stringify(d))]))
  return {
    store,
    puts: [],
    async get (id) {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return JSON.parse(JSON.stringify(store.get(id)))
    },
    async put (doc) {
      this.puts.push(JSON.parse(JSON.stringify(doc)))
      store.set(doc._id, JSON.parse(JSON.stringify(doc)))
      return { ok: true, id: doc._id, rev: '1' }
    },
    async find ({ selector }) {
      const key = Object.keys(selector)[0]
      return { docs: [...store.values()].filter(d => d[key] === selector[key]).map(d => JSON.parse(JSON.stringify(d))) }
    },
    read: id => store.get(id)
  }
}

const classChild = (id, classId = '') => ({
  _id: id,
  rosterStudentCore: true,
  sisId: `sis-${id}`,
  location: { District: 'd1', School: 'S1' },
  items: [{
    id: 'student-registration',
    inputs: [
      { name: 'student_name', value: 'A Child' },
      { name: 'grade', value: 'Grade 2' },
      { name: 'section', value: 'A' },
      { name: 'classId', value: classId }
    ]
  }]
})

describe('finding 76 — a class import re-admits an archived teacher', () => {
  const rosterTeacher = (sisId, id, over = {}) =>
    Object.assign({ _id: id, rosterTeacher: true, sisId, items: [] }, over)

  const importRun = (db, rows, ids) => importClasses(db, { userTrust: ANYONE,
    rows,
    // `allowUnsafe` only because the fixture has no matching child — the finding is about the
    // teacher list on the class document, not about enrolment.
    options: { dryRun: false, year: '2026', allowUnsafe: true },
    locationList: LOCATIONS(),
    curriculumList: CURRICULUM(),
    groupId: 'g1',
    actor: { username: 'importer' },
    now: 1700000000000,
    newId: () => ids()
  })

  const row = teacher => ({ school: 'S1', teacher, grade: 'Grade 2', stream: 'A', group: 'Awali' })

  it('REGRESSION: an archived teacher already on the class is NOT written back into accessUserIds', async () => {
    const db = classFakeDb([
      { _id: SERVICE_ACCOUNT_ID, rosterServiceAccount: true },
      { _id: templateDocId('class-registration'), fingerprint: 'x', template: CLASS_TEMPLATE() },
      rosterTeacher('111', 'prof-stays'),
      rosterTeacher('222', 'prof-gone'),
      rosterTeacher('333', 'prof-new'),
      classChild('kid-1')
    ])

    // 1. The class exists with two teachers.
    await importRun(db, [row('111'), row('222')], () => 'class-1')
    expect(db.read('class-1').accessUserIds.slice().sort()).toEqual(['prof-gone', 'prof-stays'])

    // 2. One of them departs. `teacherProfileIds` deliberately keeps naming her (history); the
    //    reconcilers subtract her from `accessUserIds`, which is what stops delivery.
    db.store.get('prof-gone').archive = true
    db.store.get('class-1').accessUserIds = ['prof-stays']

    // 3. A third teacher is added to the same class, by a file that STILL names the departed one. (A file
    //    that omits her takes her off the class outright -- a re-import replaces a class's teachers.)
    await importRun(db, [row('111'), row('222'), row('333')], () => 'class-2')

    // `teacherProfileIds` still names her (the roster's record); `accessUserIds`, which delivers,
    // has the deactivated subtracted by core's `deactivatedTeacherIds`.
    expect(db.read('class-1').accessUserIds).not.toContain('prof-gone')
    // ADMIT CASE, and the one that matters: the fix must not empty the register. Both live teachers
    // are on it, and the departed one is still on the assignment history.
    expect(db.read('class-1').accessUserIds.slice().sort()).toEqual(['prof-new', 'prof-stays'])
    expect(db.read('class-1').teacherProfileIds).toContain('prof-gone')
  })

  it('REGRESSION: a class CREATED naming an archived teacher is not born delivering to her', async () => {
    const db = classFakeDb([
      { _id: SERVICE_ACCOUNT_ID, rosterServiceAccount: true },
      { _id: templateDocId('class-registration'), fingerprint: 'x', template: CLASS_TEMPLATE() },
      rosterTeacher('111', 'prof-stays'),
      rosterTeacher('222', 'prof-gone', { archive: true }),
      classChild('kid-1')
    ])
    await importRun(db, [row('111'), row('222')], () => 'class-1')
    expect(db.read('class-1').accessUserIds).toEqual(['prof-stays'])
    // The assignment happened and is recorded; only delivery is withheld.
    expect(db.read('class-1').teacherProfileIds.slice().sort()).toEqual(['prof-gone', 'prof-stays'])
  })

  it('a BLOCKED teacher counts as deactivated too, and arrives in the trust sets from the caller', async () => {
    // A block lives in `{group}-devices`, which this service must not read. The route hands the set in,
    // exactly as it does for every reconciler. Same rule, one definition — `deactivatedTeacherIds`.
    const db = classFakeDb([
      { _id: SERVICE_ACCOUNT_ID, rosterServiceAccount: true },
      { _id: templateDocId('class-registration'), fingerprint: 'x', template: CLASS_TEMPLATE() },
      rosterTeacher('111', 'prof-stays'),
      rosterTeacher('222', 'prof-blocked'),
      classChild('kid-1')
    ])
    await importClasses(db, {
      rows: [row('111'), row('222')],
      options: { dryRun: false, year: '2026', allowUnsafe: true },
      locationList: LOCATIONS(),
      curriculumList: CURRICULUM(),
      groupId: 'g1',
      actor: { username: 'importer' },
      now: 1700000000000,
      newId: () => 'class-1',
      userTrust: { trusted: new Set(['prof-stays']), blocked: new Set(['prof-blocked']), stated: new Set(['prof-stays', 'prof-blocked']) }
    })
    expect(db.read('class-1').accessUserIds).toEqual(['prof-stays'])
    expect(db.read('class-1').teacherProfileIds).toContain('prof-blocked')
  })

  // Only a TRUSTED teacher is listed. An assigned teacher who has not confirmed a device yet keeps her
  // assignment (`teacherProfileIds`) and is listed by the recompute that her confirmation triggers.
  it('an UNCONFIRMED teacher is assigned but not listed on the class the import writes', async () => {
    const db = classFakeDb([
      { _id: SERVICE_ACCOUNT_ID, rosterServiceAccount: true },
      { _id: templateDocId('class-registration'), fingerprint: 'x', template: CLASS_TEMPLATE() },
      rosterTeacher('111', 'prof-stays'),
      rosterTeacher('222', 'prof-pending'),
      classChild('kid-1')
    ])
    await importClasses(db, {
      rows: [row('111'), row('222')],
      options: { dryRun: false, year: '2026', allowUnsafe: true },
      locationList: LOCATIONS(),
      curriculumList: CURRICULUM(),
      groupId: 'g1',
      actor: { username: 'importer' },
      now: 1700000000000,
      newId: () => 'class-1',
      userTrust: { trusted: new Set(['prof-stays']), blocked: new Set(), stated: new Set(['prof-stays', 'prof-pending']) }
    })
    expect(db.read('class-1').accessUserIds).toEqual(['prof-stays'])
    expect(db.read('class-1').teacherProfileIds).toEqual(expect.arrayContaining(['prof-stays', 'prof-pending']))
  })
})


// ---------------------------------------------------------------------------------------------
// Finding 79 — a school transfer adds a school instead of moving her.
// ---------------------------------------------------------------------------------------------

describe('finding 79 — reassigning a teacher to another school', () => {
  const PROFILE = 'prof-sharifa'
  const DOC = `user-trust:${PROFILE}`
  const OLD_SCHOOL = [{ level: 'School', id: 'SCHOOL_OLD', label: 'Ambasha' }]
  const NEW_SCHOOL = [{ level: 'School', id: 'SCHOOL_NEW', label: 'Bopwe 2' }]

  beforeEach(() => { trustStore.clear() })

  it('ADMIT CASE: a teacher with no scope yet IS stamped with the school in her row', async () => {
    const result = await ensureTrust('g1', PROFILE, 'trusted', { locationPath: OLD_SCHOOL })
    expect(result.scope).toBe('stamped')
    expect(JSON.stringify(trustStore.get(DOC).syncScope)).toContain('Ambasha')
  })

  it('FIXED: re-importing her at a DIFFERENT school moves the scope', async () => {
    await ensureTrust('g1', PROFILE, 'trusted', { locationPath: OLD_SCHOOL })
    const result = await ensureTrust('g1', PROFILE, 'trusted', { locationPath: NEW_SCHOOL })

    // Plan Task 3 (2026-11-09): the scope goes through `nextScope` (teacher-scope.js). With the defaults a
    // file school REPLACES the person's school, so a transfer is a new posting, not a second one.
    expect(result.scope).toBe('changed')
    expect(JSON.stringify(trustStore.get(DOC).syncScope)).toContain('Bopwe 2')
    expect(JSON.stringify(trustStore.get(DOC).syncScope)).not.toContain('Ambasha')
  })
})
