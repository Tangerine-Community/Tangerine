const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log
const { readSyncStamps } = require('../security/sync-stamp.js')
const { userTrustFromDoc } = require('./device-credential-issue-doc-readers')

/**
 * CSV export of the device/user monitoring list. The column list is a positive allow-list:
 * a field absent from EXPORT_COLUMNS is never emitted, whatever the source document carries.
 */
const DEFAULT_PAGE_SIZE = 500

const EXPORT_COLUMNS = [
  'device_id', 'user_profile_id', 'username',
  'app_version', 'app_tag', 'android_version', 'browser_version', 'webview_version',
  'last_sync', 'last_access', 'trust_state', 'device_locked',
  'roster', 'import_run_id',
  'upload_own_records', 'sync_direction', 'locations', 'upload_collected_at',
  'record_count', 'roster_assignments', 'participants_per_assignment',
  'personal_code_state', 'personal_code_used_at'
]

/**
 * Quote a single CSV value. An absent value becomes an empty field.
 * @param {*} value the cell value
 * @returns {string} the quoted field
 */
function cell (value) {
  if (value === null || value === undefined) { return '' }
  // A spreadsheet runs a cell that opens with one of these as a formula. `username` and the whole
  // `inventory` block reach this file unvalidated, so the leading quote goes on before any CSV quoting.
  const text = /^[=+\-@\t\r]/.test(String(value)) ? `'${value}` : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * Render rows as CSV, reading only the allow-listed columns.
 * @param {Array<object>} rows the per-user rows
 * @returns {string} the CSV document
 */
function toCsv (rows) {
  const lines = [EXPORT_COLUMNS.join(',')]
  for (const row of rows || []) {
    lines.push(EXPORT_COLUMNS.map(column => cell(row[column])).join(','))
  }
  return lines.join('\r\n')
}

/**
 * Join one scope property across a user's syncScope entries, keeping entry order.
 * @param {Array<object>} scope the user's syncScope entries
 * @param {string} key the property to read
 * @param {*} fallback the value for an entry that omits it
 * @returns {string} the joined values
 */
function scopeColumn (scope, key, fallback) {
  return scope.map(entry => (entry && entry[key] !== undefined ? entry[key] : fallback)).join(';')
}

/**
 * Render an epoch stamp as an ISO timestamp. An absent stamp stays empty.
 * @param {number} stamp epoch milliseconds
 * @returns {string} the ISO timestamp
 */
function isoStamp (stamp) {
  return stamp ? new Date(stamp).toISOString() : ''
}

/**
 * Build one export row per authorized user of each device. `upload_own_records` stays empty
 * when the user has no explicit value.
 * @param {Array<object>} devices the device documents from the improved-devices list
 * @param {object} [options] `tagByBuildId` build id to version tag, `byUser` trust, roster and code
 *   values per userProfileId, `syncByUser` last-sync epoch per userProfileId
 * @returns {Array<object>} one row per authorized user
 */
function rowsFrom (devices, options) {
  const tagByBuildId = (options && options.tagByBuildId) || new Map()
  const byUser = (options && options.byUser) || new Map()
  const syncByUser = (options && options.syncByUser) || new Map()
  const rows = []
  for (const device of devices || []) {
    const users = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
    for (const user of users) {
      const scope = Array.isArray(user.syncScope) ? user.syncScope : []
      const inventory = device.inventory || {}
      const extra = byUser.get(user.userProfileId) || {}
      rows.push({
        device_id: device.deviceId || device._id || '',
        user_profile_id: user.userProfileId || '',
        username: user.username || '',
        app_version: inventory.appVersion || '',
        app_tag: tagByBuildId.get(inventory.appVersion) || '',
        android_version: inventory.androidVersion || '',
        browser_version: inventory.browserVersion || '',
        webview_version: inventory.webviewVersion || '',
        last_sync: isoStamp(syncByUser.get(user.userProfileId)),
        last_access: isoStamp(user.lastAccessAt),
        trust_state: extra.trustState || user.trustState || '',
        device_locked: device.locked === true,
        upload_own_records: typeof user.syncCreatedByMe === 'boolean' ? user.syncCreatedByMe : '',
        locations: scopeColumn(scope, 'path', ''),
        sync_direction: scopeColumn(scope, 'direction', ''),
        upload_collected_at: scopeColumn(scope, 'collectedAt', false),
        roster: extra.roster === true,
        import_run_id: extra.importRunId || '',
        record_count: extra.recordCount || 0,
        roster_assignments: extra.rosterAssignments || 0,
        participants_per_assignment: extra.participantsPerAssignment || 0,
        personal_code_state: extra.personalCodeState || 'none',
        personal_code_used_at: isoStamp(extra.personalCodeUsedAt)
      })
    }
  }
  return rows
}

/**
 * Read a database one bounded page at a time. The export must never issue an unbounded
 * `allDocs`: a group's device store grows with every tablet, and one unlimited read is the
 * bottleneck the export exists to avoid.
 * Each page asks for one extra row, whose id becomes the next page's `startkey`.
 * @param {object} db the PouchDB handle
 * @param {number} pageSize documents per page
 * @returns {Promise<Array<object>>} every document, in id order
 */
async function readPaged (db, pageSize) {
  const limit = Math.max(1, pageSize || DEFAULT_PAGE_SIZE)
  const docs = []
  let startkey
  for (;;) {
    const options = { include_docs: true, limit: limit + 1 }
    if (startkey !== undefined) { options.startkey = startkey }
    const result = await db.allDocs(options)
    const rows = (result && result.rows) || []
    const page = rows.slice(0, limit)
    for (const row of page) {
      if (row && row.doc) { docs.push(row.doc) }
    }
    if (rows.length <= limit) { return docs }
    startkey = rows[limit].id
  }
}

/**
 * The registration-code state of one user, read from the server-only trust document.
 * The code VALUE is never read here: the export is gated on `can_access_devices`, while the
 * plaintext code stays behind `can_access_security` in `registration-codes.js`.
 * @param {object} trustDoc the `user-trust:<id>` document, if any
 * @returns {string} none, revoked, issued or used
 */
function codeState (trustDoc) {
  if (!trustDoc || !trustDoc.registrationToken) { return 'none' }
  if (trustDoc.registrationTokenRevoked === true) { return 'revoked' }
  return trustDoc.registrationTokenActive === true ? 'issued' : 'used'
}

/**
 * Assemble the monitoring CSV. Every read is bounded: the devices store is paged, and the roster
 * counts come from view indexes rather than from documents.
 * @param {object} deps `devicesDb`, `groupDb`, `releases`, optional `pageSize`
 * @returns {Promise<string>} the CSV document
 */
async function buildCsv (deps) {
  const { devicesDb, groupDb } = deps
  const docs = await readPaged(devicesDb, deps.pageSize || DEFAULT_PAGE_SIZE)

  const devices = []
  const trustByUser = new Map()
  for (const doc of docs) {
    if (doc.type === 'improved-device') { devices.push(doc) } else if (doc.type === 'user-trust') {
      trustByUser.set(doc.userProfileId, doc)
    }
  }

  const tagByBuildId = new Map(
    ((deps.releases || []).filter(r => r && r.buildId)).map(r => [r.buildId, r.versionTag || ''])
  )

  async function viewRows (name, options) {
    try {
      const result = await groupDb.query(name, options)
      return (result && result.rows) || []
    } catch (e) { return [] }
  }

  // Assignment ids per teacher, then participants per assignment: two bounded index reads,
  // joined in memory. A single view cannot answer this, since a participant names its assignment
  // but never its teacher.
  const userIds = [...new Set(
    devices.flatMap(d => (Array.isArray(d.authorizedUsers) ? d.authorizedUsers : []).map(u => u && u.userProfileId).filter(Boolean))
  )]

  const [classRows, participantRows, recordRows, syncByUser] = await Promise.all([
    viewRows('rosterClassesByTeacher', { reduce: false }),
    viewRows('rosterParticipantsByClass', { group: true, reduce: true }),
    viewRows('responsesByUserProfileId', { group: true, reduce: true }),
    readSyncStamps(groupDb, userIds)
  ])

  const participantsByClass = new Map(participantRows.map(row => [row.key, row.value || 0]))
  const classesByTeacher = new Map()
  for (const row of classRows) {
    if (!classesByTeacher.has(row.key)) { classesByTeacher.set(row.key, []) }
    classesByTeacher.get(row.key).push(row.value)
  }
  const recordsByUser = new Map(recordRows.map(row => [row.key, Math.max(0, (row.value || 0) - 1)]))

  const byUser = new Map()
  for (const [userProfileId, trustDoc] of trustByUser) {
    const classIds = classesByTeacher.get(userProfileId) || []
    byUser.set(userProfileId, {
      roster: classIds.length > 0,
      trustState: userTrustFromDoc(trustDoc),
      importRunId: trustDoc.importRunId || '',
      recordCount: recordsByUser.get(userProfileId) || 0,
      rosterAssignments: classIds.length,
      participantsPerAssignment: classIds.reduce((total, id) => total + (participantsByClass.get(id) || 0), 0),
      personalCodeState: codeState(trustDoc),
      personalCodeUsedAt: codeState(trustDoc) === 'used' ? trustDoc.tokenUpdatedAt : null
    })
  }

  return toCsv(rowsFrom(devices, { tagByBuildId, byUser, syncByUser }))
}

/**
 * GET /app/:groupId/improved-devices/export.csv
 * @param {object} req the request
 * @param {object} res the response
 * @returns {Promise<void>} nothing
 */
async function exportCsv (req, res) {
  const { groupId } = req.params
  try {
    let releases = []
    try {
      const group = await new PouchDB(couchUrl('groups')).get(groupId)
      releases = Array.isArray(group.releases) ? group.releases : []
    } catch (e) { releases = [] }
    const csv = await buildCsv({
      devicesDb: new PouchDB(couchUrl(`${groupId}-devices`)),
      groupDb: new PouchDB(couchUrl(groupId)),
      releases
    })
    res.set('Content-Type', 'text/csv; charset=utf-8')
    res.set('Content-Disposition', `attachment; filename="${groupId}-devices.csv"`)
    res.send(csv)
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'device_export_failed' })
  }
}

/**
 * Project the monitoring rows into `<groupId>-mysql`, one document per device and user, so the
 * MySQL daemon's changes feed picks them up and dispatches on `type`.
 * The same allow-list bounds the document: a row field outside EXPORT_COLUMNS is never written.
 * @param {Array<object>} rows the rows from `rowsFrom`
 * @param {object} mysqlDb the `<groupId>-mysql` PouchDB handle
 * @returns {Promise<{written: number, errors: Array<object>}>} what was written, and what failed
 */
async function syncMonitoringDocs (rows, mysqlDb) {
  let written = 0
  const errors = []
  for (const row of rows || []) {
    const docId = `device-monitoring:${row.device_id}:${row.user_profile_id}`
    try {
      const doc = { _id: docId, type: 'device-monitoring' }
      for (const column of EXPORT_COLUMNS) { doc[column] = row[column] }
      try { doc._rev = (await mysqlDb.get(docId))._rev } catch (error) { if (error.status !== 404) throw error }
      await mysqlDb.put(doc)
      written++
    } catch (error) {
      errors.push({ docId, message: error.message })
    }
  }
  return { written, errors }
}

module.exports = { EXPORT_COLUMNS, toCsv, rowsFrom, readPaged, buildCsv, exportCsv, syncMonitoringDocs }
