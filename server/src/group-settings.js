/**
 * Reads and writes the group settings the editor's App settings and Data exports pages show.
 * Only the keys listed here, each with fixed allowed values; every other key is kept as it was.
 */
const fs = require('fs-extra')
const path = require('path')
const { isDeepStrictEqual } = require('util')

const DEFAULT_PII = ['first_name', 'last_name', 'studentName', 'byUsername', 'tabletUserName', 'phone',
  'student_num', 'teacher_no', 'display_name', 'username', 'Teacher_label', 'teacher_label']

const EXIT_CLICKS = { min: 5, max: 15 }
const BOOLEAN_KEYS = ['uploadUnlockedFormReponses', 'goHomeAfterFormSubmit', 'kioskMode', 'hideProfile']
const APP_KEYS = ['languageCode', ...BOOLEAN_KEYS, 'exitClicks', 'customLoginMarkup', 'teachProperties']
const THRESHOLD_PAIRS = [
  ['attendancePrimaryThreshold', 'attendanceSecondaryThreshold'],
  ['scoringPrimaryThreshold', 'scoringSecondaryThreshold'],
  ['behaviorPrimaryThreshold', 'behaviorSecondaryThreshold']
]
const THRESHOLD_KEYS = THRESHOLD_PAIRS.flat()
const TEACH_KEYS = ['unitDates', 'studentLeaveReasons', ...THRESHOLD_KEYS]
const THRESHOLD_DEFAULTS = {
  attendancePrimaryThreshold: 80, attendanceSecondaryThreshold: 70,
  scoringPrimaryThreshold: 70, scoringSecondaryThreshold: 60,
  behaviorPrimaryThreshold: 70, behaviorSecondaryThreshold: 60
}
const DEFAULT_LEAVE_REASONS = [{ id: 'transferred', label: 'Transferred' }]
const DATE = /^\d{4}-\d{2}-\d{2}$/
const PII_NAME = /^[A-Za-z_][\w.-]{0,63}$/

/**
 * @param {number} status HTTP status for the route
 * @param {string} code machine-readable reason
 * @param {string} field the setting that was refused
 */
function refuse (status, code, field) {
  throw Object.assign(new Error(`${code}: ${field}`), { status, code, field })
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * A short plain-text value: no markup characters, at most `max` characters.
 * @returns {boolean}
 */
function isPlainText (v, max) {
  return typeof v === 'string' && v.length <= max && !/[<>]/.test(v)
}

/**
 * The allowed settings of an app-config, with defaults for missing keys.
 * @param {object} appConfig the group's app-config.json
 * @returns {object}
 */
function readAppSettings (appConfig) {
  const c = appConfig || {}
  const t = c.teachProperties || {}
  const teachProperties = {
    unitDates: Array.isArray(t.unitDates) ? t.unitDates : [],
    studentLeaveReasons: Array.isArray(t.studentLeaveReasons) && t.studentLeaveReasons.length
      ? t.studentLeaveReasons : DEFAULT_LEAVE_REASONS
  }
  THRESHOLD_KEYS.forEach(k => { teachProperties[k] = typeof t[k] === 'number' ? t[k] : THRESHOLD_DEFAULTS[k] })
  return {
    languageCode: c.languageCode || 'en',
    uploadUnlockedFormReponses: c.uploadUnlockedFormReponses === true,
    goHomeAfterFormSubmit: c.goHomeAfterFormSubmit === true,
    kioskMode: c.kioskMode === true,
    exitClicks: Number.isInteger(c.exitClicks) && c.exitClicks > 0 ? c.exitClicks : 5,
    hideProfile: c.hideProfile === true,
    customLoginMarkup: typeof c.customLoginMarkup === 'string' ? c.customLoginMarkup : '',
    teachProperties
  }
}

/**
 * Whether the tablet shows Teach for this app-config: its `modules` list has `class`.
 * @param {object} appConfig the group's app-config.json
 * @returns {boolean}
 */
function teachEnabled (appConfig) {
  return Array.isArray(appConfig && appConfig.modules) && appConfig.modules.includes('class')
}

/**
 * Lowercase id from a label, unique within `taken`.
 * @returns {string}
 */
function idFromLabel (label, taken) {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'reason'
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`
  return id
}

function checkUnitDates (list) {
  if (!Array.isArray(list)) refuse(400, 'INVALID_VALUE', 'unitDates')
  const names = new Set()
  return list.map(u => {
    if (!isPlainObject(u) || !isPlainText(u.name, 60) || !u.name.trim() || names.has(u.name.trim()) ||
      !DATE.test(u.start) || !DATE.test(u.end) || u.start > u.end) {
      refuse(400, 'INVALID_VALUE', 'unitDates')
    }
    names.add(u.name.trim())
    return { name: u.name.trim(), start: u.start, end: u.end }
  })
}

function checkLeaveReasons (list) {
  if (!Array.isArray(list) || !list.length) refuse(400, 'INVALID_VALUE', 'studentLeaveReasons')
  const labels = new Set()
  const taken = new Set(list.map(r => isPlainObject(r) && typeof r.id === 'string' && /^[a-z0-9_-]{1,40}$/.test(r.id) ? r.id : null).filter(Boolean))
  if (taken.size !== list.filter(r => isPlainObject(r) && r.id !== undefined).length) refuse(400, 'INVALID_VALUE', 'studentLeaveReasons')
  return list.map(r => {
    const label = isPlainObject(r) && isPlainText(r.label, 60) ? r.label.trim() : ''
    if (!label || labels.has(label.toLowerCase())) refuse(400, 'INVALID_VALUE', 'studentLeaveReasons')
    labels.add(label.toLowerCase())
    let id = r.id
    if (id === undefined) { id = idFromLabel(label, taken); taken.add(id) }
    return { id, label }
  })
}

function applyTeach (current, input) {
  if (!isPlainObject(input)) refuse(400, 'INVALID_VALUE', 'teachProperties')
  Object.keys(input).forEach(k => { if (!TEACH_KEYS.includes(k)) refuse(400, 'UNKNOWN_SETTING', `teachProperties.${k}`) })
  const next = { ...(current || {}) }
  if ('unitDates' in input) {
    next.unitDates = checkUnitDates(input.unitDates)
    next.units = next.unitDates.map(u => u.name)
  }
  if ('studentLeaveReasons' in input) next.studentLeaveReasons = checkLeaveReasons(input.studentLeaveReasons)
  THRESHOLD_KEYS.forEach(k => {
    if (!(k in input)) return
    if (!Number.isInteger(input[k]) || input[k] < 0 || input[k] > 100) refuse(400, 'INVALID_VALUE', k)
    next[k] = input[k]
  })
  THRESHOLD_PAIRS.forEach(([primary, secondary]) => {
    const p = typeof next[primary] === 'number' ? next[primary] : THRESHOLD_DEFAULTS[primary]
    const s = typeof next[secondary] === 'number' ? next[secondary] : THRESHOLD_DEFAULTS[secondary]
    if ((primary in input || secondary in input) && p < s) refuse(400, 'INVALID_VALUE', primary)
  })
  return next
}

/**
 * The submitted settings without the keys whose value equals the stored one.
 * @param {object} appConfig the group's app-config.json
 * @param {object} settings submitted keys from APP_KEYS
 * @returns {object}
 */
function changedSettings (appConfig, settings) {
  const stored = appConfig || {}
  const storedTeach = stored.teachProperties || {}
  const changed = {}
  Object.keys(settings).forEach(k => {
    if (k === 'teachProperties' && isPlainObject(settings[k])) {
      const teach = {}
      Object.keys(settings[k]).forEach(t => {
        if (!isDeepStrictEqual(settings[k][t], storedTeach[t])) teach[t] = settings[k][t]
      })
      if (Object.keys(teach).length) changed[k] = teach
    } else if (!isDeepStrictEqual(settings[k], stored[k])) {
      changed[k] = settings[k]
    }
  })
  return changed
}

/**
 * A copy of `appConfig` with `settings` applied. Throws `{status, code, field}` on a refused key or value.
 * @param {object} appConfig the group's app-config.json
 * @param {object} settings keys from APP_KEYS; missing keys stay as they are
 * @param {{languages: Array, classEnabled: boolean}} context translations.json entries; class module on
 * @returns {object}
 */
function applyAppSettings (appConfig, settings, { languages, classEnabled }) {
  if (!isPlainObject(settings)) refuse(400, 'INVALID_VALUE', 'settings')
  Object.keys(settings).forEach(k => { if (!APP_KEYS.includes(k)) refuse(400, 'UNKNOWN_SETTING', k) })
  settings = changedSettings(appConfig, settings)
  const next = { ...appConfig }
  if ('languageCode' in settings) {
    const language = (languages || []).find(l => l.languageCode === settings.languageCode)
    if (!language) refuse(400, 'INVALID_VALUE', 'languageCode')
    next.languageCode = language.languageCode
    next.languageDirection = language.languageDirection === 'rtl' ? 'rtl' : 'ltr'
  }
  BOOLEAN_KEYS.forEach(k => {
    if (!(k in settings)) return
    if (typeof settings[k] !== 'boolean') refuse(400, 'INVALID_VALUE', k)
    next[k] = settings[k]
  })
  if ('exitClicks' in settings) {
    const n = settings.exitClicks
    if (!Number.isInteger(n) || n < EXIT_CLICKS.min || n > EXIT_CLICKS.max) refuse(400, 'INVALID_VALUE', 'exitClicks')
    next.exitClicks = settings.exitClicks
  }
  if ('customLoginMarkup' in settings) {
    if (!isPlainText(settings.customLoginMarkup, 500)) refuse(400, 'INVALID_VALUE', 'customLoginMarkup')
    next.customLoginMarkup = settings.customLoginMarkup
  }
  if ('teachProperties' in settings) {
    if (!classEnabled) refuse(403, 'CLASS_MODULE_OFF', 'teachProperties')
    next.teachProperties = applyTeach(appConfig.teachProperties, settings.teachProperties)
  }
  return next
}

/**
 * A copy of `reportingConfig` with its `pii` list replaced.
 * @param {object} reportingConfig the group's reporting-config.json
 * @param {string[]} pii input names
 * @returns {object}
 */
function applyPii (reportingConfig, pii) {
  if (!Array.isArray(pii) || !pii.every(n => typeof n === 'string' && PII_NAME.test(n))) refuse(400, 'INVALID_VALUE', 'pii')
  return { ...(reportingConfig || {}), pii: [...new Set(pii)] }
}

/**
 * Writes `{pii: DEFAULT_PII}` to `<groupPath>/reporting-config.json` when the group has none.
 * @param {string} groupPath /tangerine/groups/<groupId>
 */
async function ensureDefaultReportingConfig (groupPath) {
  const file = path.join(groupPath, 'reporting-config.json')
  if (await fs.pathExists(file)) return
  await fs.writeJson(file, { pii: DEFAULT_PII }, { spaces: 2 })
}

module.exports = { readAppSettings, applyAppSettings, applyPii, teachEnabled, ensureDefaultReportingConfig, DEFAULT_PII, EXIT_CLICKS }
