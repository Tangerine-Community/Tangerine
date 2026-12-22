/**
 * Builds a teacher's identity from a canonical row: the `user-profile` response, the login username and the first password.
 * This is a bulk credential issuer: a username is never changed by a re-import (the row is refused) and a collision is never auto-resolved.
 * Passwords are generated, never read from the file; `mustChangePassword` is unconditional.
 */

const crypto = require('crypto')
const uuidV4 = require('uuid').v4

const {
  skeletonFrom, eachInput, setInputValue, applyLocation, locationDiffers, locationIdsOf,
  isOptionArray, optionArrayFrom, selectedOptionOf
} = require('./student-core')

/**
 * What a username may contain; the rule lives in `server/src/username-policy.js` and is re-exported here.
 * No interactive softening (space to underscore): a space in a CSV cell makes the import refuse the row.
 */
const { USERNAME_PATTERN } = require('../../../username-policy.js')

/**
 * Normalise exactly as the account store does; it must agree with `normalizeUsername` in `group-accounts.js` (the spec asserts it).
 */
function normalizeUsername (username) {
  return String(username === undefined || username === null ? '' : username).trim().toLowerCase()
}

/** Strip accents and anything not username-safe, collapsing runs of separators. */
function slug (text) {
  return String(text || '')
    .normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
}

/**
 * The username a row asks for, and where it came from. An explicit `username` column always wins.
 * Derivation is off unless asked for (`usernameSource: 'derive'`): dropping a patronymic middle name can make two people collide.
 *
 * @returns {{username: string, derived: boolean}} `username` may be '' when there was nothing to work from.
 */
function deriveUsername (row = {}, { derive = true } = {}) {
  const explicit = normalizeUsername(row.username)
  if (explicit) return { username: explicit, derived: false }
  if (!derive) return { username: '', derived: false }

  const name = row.name || [row.given_name, row.middle_name, row.family_name].filter(Boolean).join(' ')
  const words = slug(name).split('.').filter(Boolean)
  if (words.length === 0) return { username: '', derived: true }
  const parts = words.length === 1 ? [words[0]] : [words[0], words[words.length - 1]]
  return { username: parts.join('.'), derived: true }
}

/**
 * Characters a first password is built from; look-alike pairs (0/O, 1/l/I, 5/S) are absent because it is read off a screen.
 */
const PASSWORD_ALPHABET = 'abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY2346789'

/**
 * A first password: `crypto.randomBytes` with rejection sampling (no modulo bias), never `Math.random`.
 *
 * @param {number} [length] - 10 of this alphabet is ~57 bits, far past what a forced-change password needs
 */
function generatePassword (length = 10) {
  const out = []
  const limit = Math.floor(256 / PASSWORD_ALPHABET.length) * PASSWORD_ALPHABET.length
  while (out.length < length) {
    for (const byte of crypto.randomBytes(length * 2)) {
      if (byte >= limit) continue
      out.push(PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length])
      if (out.length === length) break
    }
  }
  return out.join('')
}

/** The username stored on a profile document, from whichever input the form uses for it. */
function usernameOf (doc) {
  for (const { input } of eachInput(doc)) {
    if (input.name === 'username') return normalizeUsername(input.value)
  }
  return ''
}

/**
 * Build a teacher's `user-profile` response; mirrors `buildStudentCore` except:
 *   - not `rosterOwned` (the teacher edits it on the tablet); no `accessUserIds`;
 *   - `createdBy` is the service account, not the teacher's own `_id`.
 *
 * @returns {{doc: object, findings: Array}}
 */
function buildTeacherProfile ({
  template, fields = {}, sisId, username, createdBy, groupId,
  locationPath = [], importRunId, now = Date.now(), newId = uuidV4, requireUsername = true
}) {
  if (!template) throw new Error('roster: a response template is required to build a teacher profile')
  if (!createdBy) {
    throw new Error('roster: a createdBy profile id is required -- install the roster-import service account')
  }
  if (!username && requireUsername) {
    // Refuse rather than write a profile with no login; `requireUsername: false` is self-registration, where none is intended.
    throw new Error('roster: a teacher profile needs a username')
  }

  const doc = skeletonFrom(template)
  const findings = []

  doc._id = newId()
  doc.groupId = groupId
  doc.startDatetime = (new Date(now)).toLocaleString()
  doc.startUnixtime = now

  for (const [name, value] of Object.entries(fields)) {
    const { found, unmatchedOption, options } = setInputValue(doc, name, value, template)
    if (!found) {
      findings.push({
        code: 'FIELD_NOT_IN_TEMPLATE',
        field: name,
        message: `The user-profile form has no input named "${name}", so the value was not written.`
      })
      continue
    }
    if (unmatchedOption) {
      findings.push({
        code: 'OPTION_VALUE_UNMAPPED',
        field: name,
        value,
        options,
        message: `"${name}" is a list of fixed options, and "${value}" is not one of them ` +
          `(${options.map(option => `"${option}"`).join(', ')}).`
      })
    }
  }

  // Written LAST and unconditionally, so a `username` column that also survived the field policy cannot
  // disagree with the account that is about to be created from it. Skipped entirely when there is no
  // username: writing '' would look like a login somebody failed to set rather than one not yet chosen.
  const { found: usernameInput } = username
    ? setInputValue(doc, 'username', username, template)
    : { found: true }
  if (!usernameInput) {
    findings.push({
      code: 'USERNAME_NOT_IN_TEMPLATE',
      field: 'username',
      message: 'The user-profile form has no "username" input, so the login name is not visible on the ' +
        'profile itself. The account still works -- it is bound to the profile id, not to this field -- ' +
        'but nothing on the tablet will show the teacher which name to type.'
    })
  }

  applyLocation(doc, locationPath)
  if (sisId) doc.sisId = sisId

  doc.createdBy = createdBy
  doc.rosterTeacher = true
  if (importRunId) doc.importRunId = importRunId

  return { doc, findings }
}

/**
 * What an import would change on a profile that already exists.
 *
 * The username is diffed but can only ever be REPORTED, never applied -- see rule 1 at the top. The caller
 * turns a username change into an error; this function's job is to make it visible.
 */
function diffTeacherProfile (existingDoc, fields = {}, { locationPath = [], template = null, username } = {}) {
  const current = new Map(eachInput(existingDoc).map(({ input }) => [input.name, input.value]))
  const changes = []

  if (locationDiffers(existingDoc, locationPath)) {
    const stored = locationIdsOf((current.get('location')))
    changes.push({
      field: 'location',
      from: stored.length ? stored.join(' > ') : '(empty)',
      to: locationPath.map(node => node.label || node.id).join(' > ')
    })
  }

  for (const [name, value] of Object.entries(fields)) {
    if (name === 'username') continue
    if (!current.has(name)) continue
    const stored = current.get(name)
    const from = isOptionArray(stored) ? selectedOptionOf(stored) : stored
    const same = String(from === undefined || from === null ? '' : from) === String(value)
    const shapeIsBroken = !isOptionArray(stored) && !!optionArrayFrom(template, name)
    if (same && !shapeIsBroken) continue
    changes.push({ field: name, from: shapeIsBroken ? `${from} (stored as text, not a choice)` : from, to: value })
  }

  const storedUsername = usernameOf(existingDoc)
  if (username && storedUsername && storedUsername !== username) {
    changes.push({ field: 'username', from: storedUsername, to: username })
  }

  return changes
}

/**
 * Apply fields onto an existing profile; never touches ids, flags, or the username (a rename orphans the account),
 * except to repair a profile with no username stored.
 */
function applyToExistingProfile (existingDoc, fields = {}, { locationPath = [], template = null, username } = {}) {
  const doc = JSON.parse(JSON.stringify(existingDoc))
  const findings = []
  applyLocation(doc, locationPath)

  for (const [name, value] of Object.entries(fields)) {
    if (name === 'username') continue
    const { unmatchedOption, options } = setInputValue(doc, name, value, template)
    if (unmatchedOption) {
      findings.push({
        code: 'OPTION_VALUE_UNMAPPED',
        field: name,
        value,
        options,
        message: `"${name}" is a list of fixed options, and "${value}" is not one of them ` +
          `(${options.map(option => `"${option}"`).join(', ')}).`
      })
    }
  }

  if (username && !usernameOf(doc)) setInputValue(doc, 'username', username, template)
  return { doc, findings }
}

module.exports = {
  USERNAME_PATTERN,
  PASSWORD_ALPHABET,
  normalizeUsername,
  slug,
  deriveUsername,
  generatePassword,
  usernameOf,
  buildTeacherProfile,
  diffTeacherProfile,
  applyToExistingProfile
}
