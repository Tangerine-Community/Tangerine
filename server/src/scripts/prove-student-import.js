#!/usr/bin/env node

// Prove the student import end to end in a throwaway database: import, reconcile, pull selector (needs a real CouchDB).
//   docker exec -w /tangerine/server tangerine-spi node src/scripts/prove-student-import.js
// Touches only its own database, dropped on the way in and out. Never point it at a group.

const axios = require('axios')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
const DB_NAME = 'roster-student-import-proof'
const DB_URL = `${COUCH}/${DB_NAME}`

const PouchDB = require('pouchdb')
PouchDB.plugin(require('pouchdb-find'))

const { importStudents } = require('../modules/roster/services/students')
const { putTemplate } = require('../modules/roster/services/template-store')
const { ensureServiceAccount, SERVICE_ACCOUNT_ID } = require('../modules/roster/services/service-account')
const { installGuard } = require('../security/validate-doc-update.js')
const { reconcileGroup } = require('../access-user-ids/reconcile')

const GROUP = DB_NAME
const TEACHER = 'profile-teacher-maths'
// Only a TRUSTED profile is listed in `accessUserIds` (`deactivatedTeacherIds`); this throwaway database has
// no `{group}-devices` store, so the teachers the scenario names are the trusted ones.
const TRUSTED = { trusted: new Set([TEACHER]), blocked: new Set(), stated: new Set([TEACHER]) }

const LOCATION_LIST = {
  locationsLevels: ['Region', 'District', 'School'],
  locations: {
    TZ54: {
      id: 'TZ54', label: 'Kaskazini Pemba', level: 'Region', parent: '', children: {
        TZ540112: {
          id: 'TZ540112', label: 'WETE', level: 'District', parent: 'TZ54', children: {
            SKMMS265: { id: 'SKMMS265', label: 'BOPWE', level: 'School', parent: 'TZ540112', children: {} }
          }
        }
      }
    }
  }
}

const CORE_TEMPLATE = {
  form: { id: 'student-registration' },
  type: 'response',
  collection: 'TangyFormResponse',
  items: [{
    id: 'item-1',
    inputs: [
      { name: 'student_name', value: '' },
      { name: 'student_surname', value: '' },
      { name: 'student_num', value: '' },
      { name: 'section', value: '' },
      { name: 'school', value: '' }
    ]
  }]
}

const DEFINITION = {
  id: 'class-group',
  caseRoles: [{ id: 'student', access: 'none' }, { id: 'teacher', access: 'edit' }]
}
const loadDefinitions = async () => [DEFINITION]

const rows = [
  { sourcedId: 'SIS-A', student_name: 'Amina', student_surname: 'Yusuf', student_num: '1', section: '6B', school: 'SKMMS265' },
  { sourcedId: 'SIS-J', student_name: 'Juma', student_surname: 'Ali', student_num: '2', section: '6B', school: 'SKMMS265' }
]

let failures = 0
function check (label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) console.log(`      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`)
}

const pullSelector = me => ({ $or: [{ createdBy: me }, { _id: me }, { accessUserIds: { $elemMatch: { $eq: me } } }] })

async function main () {
  if (!COUCH) throw new Error('T_COUCHDB_ENDPOINT is not set')
  await axios.delete(DB_URL).catch(() => {})
  await axios.put(DB_URL)
  const db = new PouchDB(DB_URL)

  await installGuard(db)
  await ensureServiceAccount(db, GROUP)
  await putTemplate(db, 'student-registration', CORE_TEMPLATE, { formHtml: '<x>', releaseUuid: 'r1' })

  const run = (options) => importStudents(db, {
    rows, options, locationList: LOCATION_LIST, groupId: GROUP, actor: { username: 'prover' }
  })

  // --- dry run writes nothing ---------------------------------------------------------------------
  const dry = await run({ dryRun: true })
  check('dry run reports two creations', dry.report.created, 2)
  check('dry run writes nothing', dry.applied, false)
  const afterDry = await db.find({ selector: { rosterStudentCore: true }, limit: 99 })
  check('no cores exist after a dry run', afterDry.docs.length, 0)

  // --- apply --------------------------------------------------------------------------------------
  const applied = await run({ dryRun: false })
  check('applying writes two documents', applied.written, 2)

  const cores = (await db.find({ selector: { rosterStudentCore: true }, limit: 99 })).docs
  check('CouchDB holds two cores', cores.length, 2)
  const amina = cores.find(c => c.sisId === 'SIS-A')
  check('the core is attributable to the service account', amina.createdBy, SERVICE_ACCOUNT_ID)
  check('the core is guarded', amina.rosterOwned, true)
  check('the core carries the full location path', amina.location, { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' })
  check('the core carries the row\'s values', amina.items[0].inputs.find(i => i.name === 'student_name').value, 'Amina')
  check('the core is UNDELIVERED until the reconciler runs', amina.accessUserIds, [])
  check('the audit document exists', (await db.get(`roster-run:${applied.importRunId}`)).entity, 'students')

  // --- the guard actually guards ------------------------------------------------------------------
  // Server credentials may write; a device may not. Proving only the first half would look identical to
  // a guard that refuses nothing.
  const validator = new Function('return ' + (await db.get('_design/roster-guard')).validate_doc_update)()
  let refused = false
  try {
    validator(Object.assign({}, amina, { tampered: true }), amina, { name: 'teacher', roles: ['tablet-user'] })
  } catch (e) { refused = !!e.forbidden }
  check('the guard refuses a device write to a core', refused, true)

  // --- idempotence --------------------------------------------------------------------------------
  const again = await run({ dryRun: false })
  check('a second identical import changes nothing', { unchanged: again.report.unchanged, applied: again.applied }, { unchanged: 2, applied: false })

  // --- import -> reconcile -> pull, the actual deliverable -----------------------------------------
  await db.put({
    _id: 'case-maths',
    type: 'case',
    caseDefinitionId: 'class-group',
    participants: [
      { id: 'p1', caseRoleId: 'student', inactive: false, data: { studentId: amina._id } },
      { id: 'p2', caseRoleId: 'teacher', inactive: false, data: { userId: TEACHER } }
    ]
  })

  const drifted = await reconcileGroup(db, { userTrust: TRUSTED, loadDefinitions })
  check('the drift check sees exactly the newly enrolled core', drifted.drifted.map(d => d.missing), [[TEACHER]])

  await reconcileGroup(db, { userTrust: TRUSTED, loadDefinitions, write: true })
  check('Amina is now assigned to her teacher', (await db.get(amina._id)).accessUserIds, [TEACHER])

  const visible = (await db.find({ selector: pullSelector(TEACHER), limit: 99 })).docs.map(d => d._id).sort()
  check('the pull selector delivers Amina and not Juma', visible, [amina._id])

  // --- a re-import does not undo the delivery -----------------------------------------------------
  await run({ dryRun: false })
  check('a re-import leaves the reconciler\'s work intact', (await db.get(amina._id)).accessUserIds, [TEACHER])

  // --- a column added to the FORM after the records exist -----------------------------------------
  // Proves a re-import grafts the new input (the diff once read the stored input list and saw "already correct").
  // The graft must also survive the guard: cores are `rosterOwned`, which devices may not touch.
  const withGrade = JSON.parse(JSON.stringify(CORE_TEMPLATE))
  withGrade.items[0].inputs.push({ name: 'grade', value: '' })
  await putTemplate(db, 'student-registration', withGrade, { formHtml: '<x-grade>', releaseUuid: 'r2' })

  const gradeRows = rows.map(row => Object.assign({}, row, { grade: '3' }))
  const gradeRun = (options) => importStudents(db, {
    rows: gradeRows, options, locationList: LOCATION_LIST, groupId: GROUP, actor: { username: 'prover' }
  })

  const gradeDry = await gradeRun({ dryRun: true })
  check('the new column is a CHANGE, not "already correct"',
    { updated: gradeDry.report.updated, unchanged: gradeDry.report.unchanged }, { updated: 2, unchanged: 0 })
  check('the diff names the field and says the record lacks it',
    gradeDry.report.diffs[0].changes, [{ field: 'grade', from: '(not on the record)', to: '3' }])

  await gradeRun({ dryRun: false })
  const graftedCore = await db.get(amina._id)
  const gradeInputs = graftedCore.items.flatMap(item => item.inputs).filter(input => input.name === 'grade')
  check('CouchDB holds the grafted input, exactly once', gradeInputs.length, 1)
  check('and it holds the value', gradeInputs[0] && gradeInputs[0].value, '3')
  check('the graft did not disturb the delivery', graftedCore.accessUserIds, [TEACHER])
  check('nor the attribution or the guard',
    { by: graftedCore.createdBy, owned: graftedCore.rosterOwned }, { by: SERVICE_ACCOUNT_ID, owned: true })
  const gradeAgain = await gradeRun({ dryRun: false })
  check('and the run after it is unchanged again',
    { unchanged: gradeAgain.report.unchanged, applied: gradeAgain.applied }, { unchanged: 2, applied: false })

  // --- the annex on students who ALREADY exist ----------------------------------------------------
  // Every one of these students was imported before any contact column existed, which is the state that
  // used to make the contact half unreachable: the annex was built on the create path only.
  await putTemplate(db, 'student-annex', {
    form: { id: 'student-annex' },
    type: 'response',
    collection: 'TangyFormResponse',
    items: [{ id: 'annex-1', inputs: [{ name: 'phone', value: '' }, { name: 'guardian_name', value: '' }] }]
  }, { formHtml: '<x-annex>', releaseUuid: 'r2' })

  const contactRows = gradeRows.map(row => Object.assign({}, row, { phone: '0777000111' }))
  const contactRun = (rowsIn, options) => importStudents(db, {
    rows: rowsIn, options, locationList: LOCATION_LIST, groupId: GROUP, actor: { username: 'prover' }
  })

  await contactRun(contactRows, { dryRun: false })
  const annexes = (await db.find({ selector: { annexOf: { $exists: true } }, limit: 99 })).docs
  check('an annex now exists for each existing student', annexes.length, 2)
  const aminaAnnex = annexes.find(a => a.annexOf === amina._id)
  const annexInput = name => aminaAnnex.items.flatMap(i => i.inputs).find(i => i.name === name)
  check('it carries the contact value', annexInput('phone').value, '0777000111')
  check('it is NOT roster-owned -- the teacher owns it', aminaAnnex.rosterOwned, undefined)

  // The teacher corrects the number on her tablet. This is the write the annex exists to allow, and it
  // must succeed against the real guard, not merely be absent from the import path.
  const teacherEdit = await db.get(aminaAnnex._id)
  teacherEdit.items[0].inputs.find(i => i.name === 'phone').value = '0777999888'
  await db.put(teacherEdit)

  // THE FILE IS THE REGISTER OF RECORD, so the re-import must REPLACE what she typed. A teacher who finds
  // the file wrong telephones to have the FILE corrected -- under fill-only that correction would arrive in
  // a re-import and be silently discarded, which is the opposite of the intent.
  const replacedRun = await contactRun(
    contactRows.map(row => Object.assign({}, row, { guardian_name: 'Yusuf' })), { dryRun: false })
  const afterReplace = await db.get(aminaAnnex._id)
  const phoneNow = afterReplace.items.flatMap(i => i.inputs).find(i => i.name === 'phone').value
  check('the file REPLACES the number the teacher typed', phoneNow, '0777000111')
  check('the empty field beside it was filled in the same write',
    afterReplace.items.flatMap(i => i.inputs).find(i => i.name === 'guardian_name').value, 'Yusuf')
  check('and the operator is told what was overwritten',
    replacedRun.report.warnings.filter(w => w.code === 'ANNEX_VALUE_REPLACED').length, 1)
  check('no second annex was created', (await db.find({ selector: { annexOf: { $exists: true } }, limit: 99 })).docs.length, 2)

  // A blank cell must NOT clear a value. This is the only guard between a sparsely-filled column and every
  // contact number in the group being wiped, and a fake db cannot show that the real store kept the value.
  const blankRun = await contactRun(
    contactRows.map(row => Object.assign({}, row, { phone: '' })), { dryRun: false })
  const afterBlank = await db.get(aminaAnnex._id)
  check('a blank cell leaves the stored number alone',
    afterBlank.items.flatMap(i => i.inputs).find(i => i.name === 'phone').value, '0777000111')
  check('and the row counts as unchanged, not updated', blankRun.report.unchanged >= 1, true)

  await axios.delete(DB_URL).catch(() => {})
  console.log(failures === 0
    ? '\nAll checks passed. Database dropped.'
    : `\n${failures} check(s) FAILED. Database dropped.`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(e => {
  console.error('FAILED: ' + (e.response ? JSON.stringify(e.response.data) : e.message))
  console.error(e.stack)
  axios.delete(DB_URL).catch(() => {}).then(() => process.exit(1))
})
