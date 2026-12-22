/**
 * The roster module's reads, in one place. The four canonical readers live in core
 * (`access-user-ids/reconcile.js`) and are re-exported here; this file adds the roster-only reads
 * (placement rows, eval-log rows, annexes). Dependency runs module -> core, never the reverse.
 */

const { findAll } = require('../../../access-user-ids/paged-find')
const { SERVICE_ACCOUNT_ID } = require('./service-account')
const { statusOf, ACTIVE } = require('./record-status')
const {
  readCases, readStudentCores, readRosterClasses, readTeacherProfiles
} = require('../../../access-user-ids/reconcile')

const PLACEMENT_FORM_ID = 'placement-log'

/**
 * Every placement row in a group, archived ones excluded.
 *
 * The archive filter is part of the read on purpose: a placement row is only evidence of a move while it
 * is live, and every caller that folded these rows had to remember to drop the archived ones.
 */
async function readPlacementRows (db) {
  const rows = []
  await findAll(db, { type: PLACEMENT_FORM_ID }, {
    onPage: docs => { for (const doc of docs) if (doc && statusOf(doc) === ACTIVE) rows.push(doc) }
  })
  return rows
}

/** Every flat eval-log row (`student-log`) in a group. One row per (student, subject, subtask), UPSERT. */
async function readStudentLogRows (db) {
  return findAll(db, { type: 'student-log' })
}

/**
 * Annexes by the core they belong to, first one wins. Only annexes the roster import wrote count.
 *
 * A Map rather than a list because every caller wants the lookup, and building it here keeps the
 * "an annex is a second document, not a second import" rule in one place.
 */
async function readAnnexesByCoreId (db) {
  const byCoreId = new Map()
  await findAll(db, { annexOf: { $exists: true } }, {
    onPage: docs => {
      for (const doc of docs) if (doc.annexOf && doc.createdBy === SERVICE_ACCOUNT_ID && !byCoreId.has(doc.annexOf)) byCoreId.set(doc.annexOf, doc)
    }
  })
  return byCoreId
}

/** classId -> groupNodeId, for every roster class. */
async function readClassGroupNodeIds (db) {
  const map = new Map()
  for (const doc of await readRosterClasses(db)) {
    if (doc && doc._id) map.set(doc._id, doc.groupNodeId || '')
  }
  return map
}

module.exports = {
  PLACEMENT_FORM_ID,
  findAll,
  readCases,
  readStudentCores,
  readRosterClasses,
  readTeacherProfiles,
  readPlacementRows,
  readStudentLogRows,
  readAnnexesByCoreId,
  readClassGroupNodeIds
}
