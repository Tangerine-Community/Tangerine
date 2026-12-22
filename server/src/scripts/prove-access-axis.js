// Proves the assignment axis in a throwaway database: CouchDB honours the getPullSelector clause shape,
// delivers only to the assigned user, and agrees with the client's local evaluator doc for doc.
const axios = require('axios')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
const DB = 'roster-access-axis-proof'

const SERVICE = 'profile-roster-import-service'
const TEACHER_A = 'profile-teacher-a'
const TEACHER_B = 'profile-teacher-b'

// --- the two implementations under test -------------------------------------------------

// Copied verbatim in shape from sync-couchdb.service.ts getPullSelector's own-records-only branch
// (the case that matters: an imported core reaching a teacher who has no pull scope at all).
function pullSelector (me) {
  return {
    $or: [
      { createdBy: me },
      { _id: me },
      { accessUserIds: { $elemMatch: { $eq: me } } }
    ]
  }
}

// Copied verbatim from sync-couchdb.service.ts docMatchesFlatClause.
function docMatchesFlatClause (doc, clause) {
  if (!clause || typeof clause !== 'object') { return false }
  return Object.keys(clause).every(path => {
    let value = doc
    for (const segment of path.split('.')) {
      if (value === null || typeof value !== 'object') { return false }
      value = value[segment]
    }
    const expected = clause[path]
    if (expected && typeof expected === 'object' && expected['$elemMatch']) {
      const wanted = expected['$elemMatch']['$eq']
      return Array.isArray(value) && value.some(entry => entry === wanted)
    }
    return value === expected
  })
}

// --- fixtures ---------------------------------------------------------------------------

const DOCS = [
  // The whole point: written by the service account, assigned to B. `createdBy` reaches nobody.
  { _id: 'core-assigned-to-b', form: { id: 'student-registration' }, createdBy: SERVICE, accessUserIds: [TEACHER_B] },
  // Shared student: both teachers teach the child, so the union carries both.
  { _id: 'core-assigned-to-both', form: { id: 'student-registration' }, createdBy: SERVICE, accessUserIds: [TEACHER_A, TEACHER_B] },
  // Assigned to A only — B must NOT see this one. This is the isolation half of the test.
  { _id: 'core-assigned-to-a', form: { id: 'student-registration' }, createdBy: SERVICE, accessUserIds: [TEACHER_A] },
  // Own record: reachable the old way, must still be reachable.
  { _id: 'own-record-of-b', form: { id: 'student-registration' }, createdBy: TEACHER_B },
  // Imported but assigned to nobody yet — reachable by nobody, and that must be visible, not silent.
  { _id: 'core-unassigned', form: { id: 'student-registration' }, createdBy: SERVICE, accessUserIds: [] },
  // No accessUserIds field at all: every pre-existing doc on every existing deployment looks like
  // this. The axis must be inert against it.
  { _id: 'legacy-doc-no-field', form: { id: 'student-registration' }, createdBy: 'profile-someone-else' },
  // Hostile shapes: the field present but not an array, and an array of objects. Neither may match,
  // and neither may make the local evaluator throw.
  { _id: 'malformed-string-field', form: { id: 'student-registration' }, createdBy: SERVICE, accessUserIds: TEACHER_B },
  { _id: 'malformed-object-entries', form: { id: 'student-registration' }, createdBy: SERVICE, accessUserIds: [{ id: TEACHER_B }] },
  { _id: TEACHER_B, form: { id: 'user-profile' }, createdBy: TEACHER_B }
]

const EXPECTED_FOR_B = new Set(['core-assigned-to-b', 'core-assigned-to-both', 'own-record-of-b', TEACHER_B])
const EXPECTED_FOR_A = new Set(['core-assigned-to-a', 'core-assigned-to-both'])

async function main () {
  if (!COUCH) { throw new Error('T_COUCHDB_ENDPOINT is not set; run this inside the container.') }
  await axios.delete(`${COUCH}/${DB}`).catch(() => null)
  await axios.put(`${COUCH}/${DB}`)
  await axios.post(`${COUCH}/${DB}/_bulk_docs`, { docs: DOCS })
  await axios.post(`${COUCH}/${DB}/_index`, { index: { fields: ['accessUserIds'] } })

  let failures = 0
  const check = (label, ok, detail) => {
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${detail ? ' -- ' + detail : ''}`)
    if (!ok) { failures++ }
  }

  for (const [who, expected] of [[TEACHER_B, EXPECTED_FOR_B], [TEACHER_A, EXPECTED_FOR_A]]) {
    const selector = pullSelector(who)
    const found = new Set((await axios.post(`${COUCH}/${DB}/_find`, { selector, limit: 100 })).data.docs.map(d => d._id))
    console.log(`\n${who} pulls: ${[...found].sort().join(', ') || '(nothing)'}`)
    check('CouchDB returns exactly the expected set',
      found.size === expected.size && [...expected].every(id => found.has(id)),
      `expected ${[...expected].sort().join(', ')}`)

    // Cross-check: the local evaluator must reach the same verdict on every doc, or the purge pass
    // will tombstone something the server just delivered.
    const clauses = selector.$or
    const disagreements = DOCS.filter(doc => {
      const local = clauses.some(clause => docMatchesFlatClause(doc, clause))
      return local !== found.has(doc._id)
    }).map(doc => doc._id)
    check('the local evaluator agrees with CouchDB on all ' + DOCS.length + ' docs',
      disagreements.length === 0, disagreements.join(', '))
  }

  // The index is used, not just present.
  const explain = (await axios.post(`${COUCH}/${DB}/_explain`, {
    selector: { accessUserIds: { $elemMatch: { $eq: TEACHER_B } } }
  })).data
  console.log(`\nindex chosen for a bare assignment query: ${JSON.stringify(explain.index.name)} (type ${explain.index.type})`)
  check('a bare assignment query does not fall back to _all_docs', explain.index.type !== 'special',
    JSON.stringify(explain.index))

  await axios.delete(`${COUCH}/${DB}`)
  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(error => {
  console.error('FAILED: ' + (error.response ? JSON.stringify(error.response.data) : error.message))
  process.exit(1)
})
