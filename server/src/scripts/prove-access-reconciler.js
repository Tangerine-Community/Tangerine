#!/usr/bin/env node

// Prove the accessUserIds reconciler against real CouchDB in a throwaway database (drops it in and out; never point at a group).
// Asserts the Mango selectors match and that the pull selector then delivers each student to her teachers only.
//   docker exec -w /tangerine/server tangerine-spi node src/scripts/prove-access-reconciler.js

const axios = require('axios')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
const DB_NAME = 'roster-access-reconciler-proof'
const DB_URL = `${COUCH}/${DB_NAME}`

const PouchDB = require('pouchdb')
PouchDB.plugin(require('pouchdb-find'))

const { reconcileGroup } = require('../access-user-ids/reconcile')

const MATHS_TEACHER = 'profile-teacher-maths'
const KISW_TEACHER = 'profile-teacher-kisw'
// Only a TRUSTED profile is listed in `accessUserIds` (`deactivatedTeacherIds`); this throwaway database has
// no `{group}-devices` store, so the teachers the scenario names are the trusted ones.
const TRUSTED = { trusted: new Set([MATHS_TEACHER, KISW_TEACHER]), blocked: new Set(), stated: new Set([MATHS_TEACHER, KISW_TEACHER]) }
const AMINA = 'core-amina'
const JUMA = 'core-juma'

const DEFINITION = {
  id: 'class-group',
  caseRoles: [
    { id: 'student', label: 'Student', access: 'none' },
    { id: 'teacher', label: 'Teacher', access: 'edit' }
  ]
}
const loadDefinitions = async () => [DEFINITION]

const student = (studentId, over = {}) => Object.assign(
  { id: `p-${studentId}`, caseRoleId: 'student', inactive: false, data: { studentId } }, over)
const teacher = userId => ({ id: `p-${userId}`, caseRoleId: 'teacher', inactive: false, data: { userId } })

let failures = 0
function check (label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) console.log(`      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`)
}

/** The own-records-only branch of getPullSelector, which is the branch that matters here. */
const pullSelector = me => ({ $or: [{ createdBy: me }, { _id: me }, { accessUserIds: { $elemMatch: { $eq: me } } }] })

async function idsVisibleTo (db, me) {
  const result = await db.find({ selector: pullSelector(me), limit: 999 })
  return result.docs.map(d => d._id).sort()
}

async function main () {
  if (!COUCH) throw new Error('T_COUCHDB_ENDPOINT is not set')

  await axios.delete(DB_URL).catch(() => {})
  await axios.put(DB_URL)
  const db = new PouchDB(DB_URL)

  // Two students, two subjects. Amina takes both; Juma takes Mathematics only. The Mathematics teacher
  // teaches both children, so he is the id that must survive a change to either one of them.
  await db.bulkDocs([
    { _id: AMINA, rosterStudentCore: true, rosterOwned: true, createdBy: 'roster-import-service-account', sisId: 'SIS-A' },
    { _id: JUMA, rosterStudentCore: true, rosterOwned: true, createdBy: 'roster-import-service-account', sisId: 'SIS-J' },
    {
      _id: 'case-maths',
      type: 'case',
      caseDefinitionId: 'class-group',
      participants: [student(AMINA), student(JUMA), teacher(MATHS_TEACHER)]
    },
    {
      _id: 'case-kisw',
      type: 'case',
      caseDefinitionId: 'class-group',
      participants: [student(AMINA), teacher(KISW_TEACHER)]
    }
  ])

  // --- the selectors reach the documents at all --------------------------------------------------
  const dry = await reconcileGroup(db, { userTrust: TRUSTED, loadDefinitions })
  check('CouchDB returns both cases to the reconciler', dry.cases, 2)
  check('CouchDB returns both student cores to the reconciler', dry.checked, 2)
  check('a dry run writes nothing', dry.written, 0)
  check('both cores report drift before the first reconcile', dry.drifted.length, 2)

  // --- the union is written -----------------------------------------------------------------------
  const applied = await reconcileGroup(db, { userTrust: TRUSTED, loadDefinitions, write: true })
  check('applying writes both cores', applied.written, 2)
  check('Amina holds both of her teachers', (await db.get(AMINA)).accessUserIds, [KISW_TEACHER, MATHS_TEACHER])
  check('Juma holds only his', (await db.get(JUMA)).accessUserIds, [MATHS_TEACHER])

  const second = await reconcileGroup(db, { userTrust: TRUSTED, loadDefinitions, write: true })
  check('a second pass is idempotent', { drifted: second.drifted.length, written: second.written }, { drifted: 0, written: 0 })

  // --- the axis then delivers, which is the point of the whole exercise ---------------------------
  check('the Mathematics teacher receives both children', await idsVisibleTo(db, MATHS_TEACHER), [AMINA, JUMA])
  check('the Kiswahili teacher receives only Amina', await idsVisibleTo(db, KISW_TEACHER), [AMINA])
  check('a teacher at the school who teaches neither receives nothing', await idsVisibleTo(db, 'profile-stranger'), [])

  // --- the union rule under a transfer, which is where an incremental update goes wrong -----------
  // Amina leaves Mathematics. The Mathematics teacher must lose her -- but NOT because of a subtraction:
  // he still teaches Juma, so a naive "remove his id" would break Juma too.
  const maths = await db.get('case-maths')
  maths.participants = maths.participants.map(p =>
    p.data && p.data.studentId === AMINA
      ? Object.assign({}, p, { data: Object.assign({}, p.data, { status: 'transferred' }) })
      : p)
  await db.put(maths)

  await reconcileGroup(db, { userTrust: TRUSTED, loadDefinitions, write: true })
  check('Amina keeps only Kiswahili after the transfer', (await db.get(AMINA)).accessUserIds, [KISW_TEACHER])
  check('Juma is untouched by her transfer', (await db.get(JUMA)).accessUserIds, [MATHS_TEACHER])
  check('the Mathematics teacher no longer matches Amina', await idsVisibleTo(db, MATHS_TEACHER), [JUMA])

  // --- fails closed on a definition that declares no access --------------------------------------
  const closed = await reconcileGroup(db, { userTrust: TRUSTED, loadDefinitions: async () => [{ id: 'class-group', caseRoles: [{ id: 'teacher' }] }] })
  check('a definition without `access` grants nothing', closed.drifted.map(d => d.computed), [[], []])

  await axios.delete(DB_URL).catch(() => {})

  console.log(failures === 0
    ? '\nAll checks passed. Database dropped.'
    : `\n${failures} check(s) FAILED. Database dropped.`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(e => {
  console.error('FAILED: ' + (e.response ? JSON.stringify(e.response.data) : e.message))
  axios.delete(DB_URL).catch(() => {}).then(() => process.exit(1))
})
