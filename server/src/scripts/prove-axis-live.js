// Proves the assignment axis on the live group by seeding records assigned to the user, another user and nobody.
// --stage=seed then --stage=grant (device sync between): the record must be ABSENT after seed, PRESENT after grant.
// Usage: prove-axis-live.js <groupId> [assignedProfileId] [--keep] [--prefix=<s>] [--stage=seed|grant]
const axios = require('axios')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
const args = process.argv.slice(2)
const keep = args.includes('--keep')
const prefixArg = (args.find(a => a.startsWith('--prefix=')) || '').split('=')[1] || ''
const stage = (args.find(a => a.startsWith('--stage=')) || '').split('=')[1] || ''
const [G, assignedArg] = args.filter(a => !a.startsWith('--'))

const SERVICE = 'axis-test-service-account-does-not-exist'
// Every fixture id starts `axis-test-` whatever the prefix, so check 4 below can recognise a previous
// run's leftovers as fixtures rather than reporting them as real data that acquired an assignment.
const P = prefixArg ? `axis-test-${prefixArg}-` : 'axis-test-'
const IDS = { mine: `${P}assigned-to-me`, theirs: `${P}assigned-to-other`, nobody: `${P}assigned-to-nobody` }
const GRANT_ID = `${P}grant-target`

// Exactly the shape in the released bundle: accessUserIds:{$elemMatch:{$eq:t.createdByUserId}}
const accessClause = (me) => ({ accessUserIds: { $elemMatch: { $eq: me } } })

function seed (id, accessUserIds, label) {
  return {
    _id: id,
    collection: 'TangyFormResponse',
    form: { id: 'student-registration', title: 'Student Registration' },
    createdBy: SERVICE,
    rosterOwned: true,
    complete: true,
    ...(accessUserIds ? { accessUserIds } : {}),
    items: [{ id: 'student', inputs: [{ name: 'first_name', value: 'AXIS-TEST' }, { name: 'last_name', value: label }] }]
  }
}

async function put (body) {
  const existing = await axios.get(`${COUCH}/${G}/${body._id}`).then(r => r.data).catch(() => null)
  if (existing) { body._rev = existing._rev }
  await axios.put(`${COUCH}/${G}/${body._id}`, body)
}

async function remove (id) {
  const existing = await axios.get(`${COUCH}/${G}/${id}`).then(r => r.data).catch(() => null)
  if (existing) { await axios.delete(`${COUCH}/${G}/${id}?rev=${existing._rev}`) }
}

/**
 * The incremental grant: does adding a user to `accessUserIds` on a record that ALREADY EXISTS reach a
 * device that has already synced? Replication walks `_changes`, and the grant bumps the revision, so
 * it should -- but every other fixture here is assigned before first contact, so nothing tested it.
 */
async function runStage (me) {
  if (stage !== 'seed' && stage !== 'grant') { throw new Error(`--stage must be seed or grant, got '${stage}'`) }

  if (stage === 'seed') {
    await put(seed(GRANT_ID, null, 'GRANT-TARGET'))
    const hits = (await axios.post(`${COUCH}/${G}/_find`, { selector: accessClause(me), limit: 50 })).data.docs.map(d => d._id)
    if (hits.includes(GRANT_ID)) { throw new Error('seeded unassigned but the selector matches it -- the test would prove nothing') }
    console.log(`seeded UNASSIGNED: ${GRANT_ID}`)
    console.log('\nNow sync the device. Expect the record to be ABSENT -- that is the half that makes')
    console.log('the next step mean anything. Then re-run with --stage=grant and the same --prefix.')
    return
  }

  // grant
  const doc = await axios.get(`${COUCH}/${G}/${GRANT_ID}`).then(r => r.data)
    .catch(() => { throw new Error(`${GRANT_ID} does not exist -- run --stage=seed first, with the same --prefix`) })
  if (doc.accessUserIds) { throw new Error(`${GRANT_ID} already carries accessUserIds; the before-state is gone, re-seed with a fresh --prefix`) }
  const before = doc._rev
  doc.accessUserIds = [me]
  await axios.put(`${COUCH}/${G}/${GRANT_ID}`, doc)
  const after = await axios.get(`${COUCH}/${G}/${GRANT_ID}`).then(r => r.data)
  const hits = (await axios.post(`${COUCH}/${G}/_find`, { selector: accessClause(me), limit: 50 })).data.docs.map(d => d._id)
  console.log(`granted ${me} on ${GRANT_ID}`)
  console.log(`  rev ${before} -> ${after._rev}   (a new revision, so it appears in _changes)`)
  console.log(`  ${hits.includes(GRANT_ID) ? 'ok  ' : 'FAIL'}  the selector now matches it`)
  console.log('\nNow sync the device again. Expect the record to be PRESENT.')
  if (!hits.includes(GRANT_ID)) { process.exit(1) }
}

async function main () {
  // Two real user-profile ids from this group's own data.
  const profiles = (await axios.post(`${COUCH}/${G}/_find`, {
    selector: { 'form.id': 'user-profile' }, fields: ['_id'], limit: 2
  })).data.docs.map(d => d._id)
  if (profiles.length < 1) { throw new Error('no user-profile docs in this group') }
  const me = assignedArg || profiles[0]
  if (assignedArg) {
    // Fail loudly rather than seeding a fixture nobody can receive.
    await axios.get(`${COUCH}/${G}/${assignedArg}`)
      .catch(() => { throw new Error(`no user-profile ${assignedArg} in ${G}`) })
  }
  const other = profiles.find(id => id !== me) || 'profile-nobody-else'
  console.log(`group        ${G}`)
  console.log(`assigned to  ${me}   (a real user-profile in this group)`)
  console.log(`control      ${other}`)
  console.log(`createdBy    ${SERVICE}   (deliberately not a real user)\n`)

  if (stage) { return await runStage(me) }

  await put(seed(IDS.mine, [me], 'ASSIGNED-TO-ME'))
  await put(seed(IDS.theirs, [other], 'ASSIGNED-TO-OTHER'))
  await put(seed(IDS.nobody, null, 'ASSIGNED-TO-NOBODY'))

  let failures = 0
  const check = (label, ok, detail) => {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label}${detail ? ' -- ' + detail : ''}`)
    if (!ok) { failures++ }
  }

  // 1. The axis delivers.
  const mine = (await axios.post(`${COUCH}/${G}/_find`, { selector: accessClause(me), limit: 50 })).data.docs.map(d => d._id)
  check('the record assigned to this user is returned', mine.includes(IDS.mine))
  check('the record assigned to someone else is NOT returned', !mine.includes(IDS.theirs))
  check('the unassigned record is NOT returned', !mine.includes(IDS.nobody))

  // 2. Isolation from the other side.
  const theirs = (await axios.post(`${COUCH}/${G}/_find`, { selector: accessClause(other), limit: 50 })).data.docs.map(d => d._id)
  check('the other user does not receive this user\'s record', !theirs.includes(IDS.mine))

  // 3. The axis is the ONLY thing delivering it: the pre-change selector must miss it entirely.
  const legacyOnly = (await axios.post(`${COUCH}/${G}/_find`, {
    selector: { $or: [{ createdBy: me }, { _id: me }] }, limit: 200
  })).data.docs.map(d => d._id)
  check('the pre-change own-records selector misses it (so arrival can only be the axis)',
    !legacyOnly.includes(IDS.mine))

  // 4. Real data is untouched: nothing outside the fixtures acquired an assignment.
  const everyAssigned = (await axios.post(`${COUCH}/${G}/_find`, {
    selector: { accessUserIds: { $exists: true } }, fields: ['_id'], limit: 200
  })).data.docs.map(d => d._id)
  const strays = everyAssigned.filter(id => id.substr(0, 'axis-test-'.length) !== 'axis-test-')
  check('no pre-existing document in this group carries accessUserIds', strays.length === 0, strays.slice(0, 5).join(', '))

  // 5. The index serves it rather than a full scan.
  const explain = (await axios.post(`${COUCH}/${G}/_explain`, { selector: accessClause(me) })).data
  check('served by a json index, not _all_docs', explain.index.type !== 'special',
    `${explain.index.type} ${explain.index.name}`)

  if (!keep) {
    // Every `axis-test-` doc, not just this run's -- otherwise a run with --prefix leaves the
    // previous run's fixtures behind on the server and on every device that pulled them.
    const all = (await axios.get(
      `${COUCH}/${G}/_all_docs?startkey=%22axis-test-%22&endkey=%22axis-test-%EF%BF%B0%22`
    )).data.rows.map(r => r.id)
    for (const id of all) { await remove(id) }
    console.log(`\nfixtures removed: ${all.length}`)
  } else {
    console.log(`\nfixtures KEPT for a device test: ${Object.values(IDS).join(', ')}`)
    console.log(`assigned user: ${me}`)
  }
  console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(e => { console.error('FAILED: ' + (e.response ? JSON.stringify(e.response.data) : e.message)); process.exit(1) })
