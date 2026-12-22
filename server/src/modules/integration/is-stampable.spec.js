/**
 * The digest must be invisible to the accessUserIds reconciler (a second writer on `location` would empty it).
 * It is excluded structurally (`isStampable` needs a classId, the digest has none); this spec pins that.
 * The digest is built through the real writer path, never hand-written.
 */

const { isStampable, classIdOf } = require('../../access-user-ids/reconcile-responses.js')
const {
  resolve, emptyDigest, fold, prune, rollup
} = require('../../../../shared/integration/digest.js')

const LEVELS = ['Region', 'District', 'School']

const PIPELINE = {
  id: 'coach-school-digest',
  locationLevels: LEVELS,
  correlate: { by: 'location', levels: ['School'] },
  partitionBy: { by: 'location', level: 'teacher', fallback: 'createdBy', labelField: 'input:teacherName' },
  periods: ['current', 'week', 'month'],
  retain: { week: 8, month: 12 },
  inputs: [
    {
      id: 'evals',
      match: { 'doc:type': 'student-log' },
      aggregate: [
        { fn: 'count', as: 'n' },
        { fn: 'distinctCount', field: 'doc:studentId', as: 'students' },
        { fn: 'avg', field: 'input:percentage', as: 'avgPercentage' }
      ]
    }
  ]
}

/**
 * A source row that DOES name a class -- the ordinary case. Its `classId` must stay on the source and
 * never reach the digest, which is the whole point of the assertion below.
 */
const sourceDoc = (overrides = {}) => ({
  _id: 'student-log_S-1_C-9_I-3',
  _rev: '1-a',
  collection: 'TangyFormResponse',
  type: 'student-log',
  classId: 'class-9',
  studentId: 'S-1',
  timestamp: Date.UTC(2026, 8, 15, 9, 0, 0),
  location: { Region: 'TZ52', District: 'D1', School: 'S1', teacher: 'T-01' },
  items: [ { inputs: [
    { name: 'percentage', value: 80 },
    { name: 'localDate', value: '2026-09-15' },
    { name: 'teacherName', value: 'Asha' }
  ] } ],
  ...overrides
})

/** The writer's own path, minus the database. */
function buildDigest (docs = [sourceDoc()]) {
  let digest = emptyDigest('School', 'S1', { Region: 'TZ52', District: 'D1', School: 'S1' }, 'svc-1')
  for (const doc of docs) {
    for (const contribution of resolve(doc, PIPELINE)) {
      if (contribution.nodeId !== 'S1') continue
      digest = fold(digest, contribution, { at: Date.UTC(2026, 8, 15, 12, 0, 0) })
    }
  }
  digest = prune(digest, PIPELINE.retain)
  return { ...digest, rollup: rollup(digest.contributions, PIPELINE, { asOf: new Date(Date.UTC(2026, 8, 15)) }) }
}

describe('step 4 -- the digest is structurally invisible to the accessUserIds reconciler', () => {

  it('produces a digest the reconciler will not claim', () => {
    const digest = buildDigest()
    expect(digest.contributions).not.toEqual({})     // the fixture actually carried data
    expect(isStampable(digest)).toBe(false)
  })

  it('carries NO class at either path classIdOf reads', () => {
    const digest = buildDigest()
    expect(digest.classId).toBeUndefined()
    expect(digest.metadata && digest.metadata.studentRegistrationDoc).toBeUndefined()
    expect(classIdOf(digest)).toBe('')
  })

  it('keeps class information NESTED, where classIdOf cannot see it', () => {
    // The coach still has to know which classes the numbers cover. Nested under a teacher row is the
    // only safe place: `classIdOf` reads `doc.classId` and `doc.metadata.studentRegistrationDoc.classId`
    // and nothing deeper.
    const nested = { ...buildDigest(), rollup: { teachers: [{ teacherKey: 'T-01', classes: [{ classId: 'class-9' }] }] } }
    expect(classIdOf(nested)).toBe('')
    expect(isStampable(nested)).toBe(false)
  })

  it('the SOURCE row it was built from IS stampable -- so the exclusion is the digests own shape', () => {
    // The admit case. Without it this suite would pass against an `isStampable` that returns false for
    // everything, which is how findings 36, 37, 40 and 46 survived their tests.
    expect(isStampable(sourceDoc({ type: 'attendance', form: { id: 'attendance' } }))).toBe(true)
  })

  it('BITES: adding a top-level classId makes the reconciler claim the digest', () => {
    // The mutation this spec exists to catch, asserted rather than performed by hand.
    expect(isStampable({ ...buildDigest(), classId: 'class-9' })).toBe(true)
  })

  it('BITES: so does a classId hidden under metadata.studentRegistrationDoc', () => {
    const digest = buildDigest()
    expect(isStampable({ ...digest, metadata: { studentRegistrationDoc: { classId: 'class-9' } } })).toBe(true)
  })

  it('names WHICH guard is doing the work -- neither the type nor the form id excludes it', () => {
    // `integration-digest` is in neither exclusion list; only the absence of a class keeps it out. Do not tidy that up.
    const withClass = { ...buildDigest(), classId: 'class-9' }
    expect(isStampable(withClass)).toBe(true)
    expect(isStampable({ ...withClass, type: 'usage-log' })).toBe(false)   // an exclusion that DOES work
  })

  it('an archived digest is excluded too, for a different reason', () => {
    expect(isStampable({ ...buildDigest(), classId: 'class-9', archive: true })).toBe(false)
  })
})
