/**
 * Which inputs are PII (`identifier`) for the sanitized CSV pass and every mysql-js output.
 * The group's form definitions are the authority; the flag stored on a response input only adds to it.
 * A column is an identifier if it equals, or ends in `_<name>` or `.<name>` of, an identifier input (plus optional `_<n>`).
 */
const fs = require('fs-extra')

const CONTENT_ROOT = '/tangerine/client/content/groups'

// Attribute-aware tag scan, so a `>` inside show-if="a > b" does not end the tag early.
const TAG = /<[a-z][\w-]*((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/gi
const ATTR = /([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g

function identifierNamesInHtml(html) {
  const names = new Set()
  for (const tag of html.matchAll(TAG)) {
    const attrs = {}
    for (const a of tag[1].matchAll(ATTR)) {
      attrs[a[1].toLowerCase()] = a[2] !== undefined ? a[2] : a[3] !== undefined ? a[3] : (a[4] || '')
    }
    if ('identifier' in attrs && attrs.name) names.add(attrs.name)
  }
  return names
}

// ponytail: 60s per-process cache; a form newly marked `identifier` applies within a minute.
const cache = new Map()

/**
 * Names of the inputs the group's forms mark `identifier`. Throws when forms.json cannot be read.
 * @param {string} groupId
 * @returns {Promise<string[]>}
 */
async function formIdentifierNames(groupId) {
  const root = `${CONTENT_ROOT}/${groupId}`
  const forms = JSON.parse(await fs.readFile(`${root}/forms.json`, 'utf8'))
  const names = new Set()
  for (const form of forms) {
    if (!form || !form.src) continue
    let html
    try {
      html = await fs.readFile(`${root}/${form.src.replace('./assets/', '')}`, 'utf8')
    } catch (err) {
      continue // a listed form with no file cannot have produced a response
    }
    identifierNamesInHtml(html).forEach(name => names.add(name))
  }
  return [...names]
}

// Throws when forms.json cannot be read; callers fail closed on that.
async function identifierInputNames(groupId) {
  const cached = cache.get(groupId)
  if (cached && Date.now() - cached.at < 60000) return cached.names
  const names = new Set(await formIdentifierNames(groupId))
  // The group's reporting-config.json `pii` list names fields no form defines, such as the
  // `studentName` that placement-log and student-log are written with in code.
  try {
    const config = JSON.parse(await fs.readFile(`/tangerine/groups/${groupId}/reporting-config.json`, 'utf8'))
    if (Array.isArray(config.pii)) config.pii.forEach(name => { if (typeof name === 'string') names.add(name) })
  } catch (err) {
    if (err.code !== 'ENOENT') throw err // unreadable config fails closed, like forms.json
  }
  const list = [...names]
  cache.set(groupId, { at: Date.now(), names: list })
  return list
}

function isIdentifierColumn(key, names) {
  const base = key.replace(/_\d+$/, '')
  return [key, base].some(k => names.some(name => k === name || k.endsWith(`_${name}`) || k.endsWith(`.${name}`)))
}

// `names === null` (definitions unreadable) falls back to the flag the response itself carries.
function isIdentifierInput(input, names) {
  return Boolean(input.identifier) || (names !== null && names.includes(input.name))
}

// Names for a sanitized pass, or null when the form definitions are unreadable.
async function identifierNamesOrNull(groupId, log) {
  try {
    return await identifierInputNames(groupId)
  } catch (err) {
    if (log) log.error(`identifier inputs for ${groupId} unreadable, failing closed: ${err.message}`)
    return null
  }
}

// Drop every column a hook added (i.e. not in `ownColumns`) that is an identifier. With no readable
// definitions, every column a hook added goes.
function dropIdentifierColumnsAddedByHooks(flat, ownColumns, names) {
  for (const key of Object.keys(flat)) {
    if (ownColumns.has(key)) continue
    if (names === null || isIdentifierColumn(key, names)) delete flat[key]
  }
}

// Drop identifier columns from a form's own flattened output, e.g. `teacher.Teacher_label` from a
// location picker whose deepest level is a person. With unreadable definitions (null) drop nothing:
// each input was already filtered by the flag it carries.
function dropIdentifierColumns(flat, names) {
  if (names === null) return
  for (const key of Object.keys(flat)) {
    if (isIdentifierColumn(key, names)) delete flat[key]
  }
}

// A Teach register row copies each list item's fields (the item carries the child's name) plus
// `sr_<field>` columns. Drop the identifier ones; with no readable definitions keep only `keep`.
function dropIdentifierColumnsFromRow(row, names, keep) {
  for (const key of Object.keys(row)) {
    if (names === null ? !keep.has(key) : isIdentifierColumn(key, names)) delete row[key]
  }
}

module.exports = {
  formIdentifierNames,
  identifierInputNames,
  identifierNamesOrNull,
  isIdentifierColumn,
  isIdentifierInput,
  dropIdentifierColumnsAddedByHooks,
  dropIdentifierColumns,
  dropIdentifierColumnsFromRow,
  identifierNamesInHtml
}
