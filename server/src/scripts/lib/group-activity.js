/**
 * Orders groups for an upgrade by how recently their records changed. Only reads.
 */
const { parseArgs } = require('util')
const { createFetch } = require('./prewarm-views.js')

const DAY = 24 * 60 * 60 * 1000
const CHANGES = 100

/** Milliseconds of a number, a number held as text or an ISO date; 0 for anything else and for a date after `latest`. */
function toMs (value, latest) {
  let ms = 0
  if (typeof value === 'number') { ms = value }
  else if (/^\d{12,14}$/.test(value)) { ms = Number(value) }
  else if (/^\d{4}-\d\d-\d\d/.test(value)) { ms = Date.parse(value) }
  return ms > 0 && ms <= latest ? ms : 0
}

/**
 * The upload date of a record; without one, the newest of its start, end and last modified dates.
 * @param {object} doc - The record.
 * @param {number} now - Current time in ms. A date more than one day after it is ignored.
 * @returns {number} Milliseconds, or 0 when the record has no usable date.
 */
function recordDate (doc, now) {
  const read = field => toMs(doc[field], now + DAY)
  return read('uploadDatetime') || Math.max(read('startUnixtime'), read('endUnixtime'), read('lastModified'))
}

/**
 * Sorts groups: active first, then groups with no dated record, then the rest; smallest first in each part.
 * A group that cannot be read counts as active.
 * @param {object} options - `target` endpoint and `days`, plus optional `now`, `get`, `sleep`, `log`.
 * @param {string[]} groupNames
 * @returns {Promise<Array<{name: string, active: boolean, lastRecord: number, size: number}>>}
 */
async function planGroups ({ days, now = Date.now(), ...options }, groupNames) {
  const fetch = createFetch(options)
  const groups = []
  for (const name of groupNames) {
    const db = encodeURIComponent(name)
    const info = await fetch(`/${db}`)
    const changes = info && await fetch(`/${db}/_changes?descending=true&limit=${CHANGES}&include_docs=true`)
    const records = ((changes && changes.results) || []).map(row => row.doc).filter(doc => doc && !doc._id.startsWith('_design/'))
    const lastRecord = records.reduce((newest, doc) => Math.max(newest, recordDate(doc, now)), 0)
    groups.push({ name, active: !changes || lastRecord >= now - days * DAY, lastRecord, size: (info && info.sizes.external) || 0 })
  }
  const part = group => group.active ? 0 : group.lastRecord ? 2 : 1
  return groups.sort((a, b) => part(a) - part(b) || a.size - b.size)
}

/**
 * Reads `--active-days <n>`. Throws on any other argument and on a value that is not a whole number above 0.
 * @param {string[]} argv
 * @returns {number|null} The number of days, or null when the option is absent.
 */
function readActiveDays (argv) {
  const value = parseArgs({ args: argv, options: { 'active-days': { type: 'string' } } }).values['active-days']
  if (value === undefined) { return null }
  if (!/^[1-9]\d*$/.test(value)) { throw new Error('--active-days needs a whole number above 0') }
  return Number(value)
}

module.exports = { recordDate, planGroups, readActiveDays }
