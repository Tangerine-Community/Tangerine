/**
 * Builds a student core (and annex) from a canonical row: the pure half, template + row -> `TangyFormResponse`.
 * It only fills inputs that already exist in the template; a field with no input is reported
 * (`FIELD_NOT_IN_TEMPLATE`), never invented.
 */

const uuidV4 = require('uuid').v4

/**
 * Fields the import must never copy from a template: `_id`/`_rev` and the collection provenance
 * (who, device, when, where), which would falsely attribute every child to the template's generator.
 */
const NOT_INHERITED_FROM_TEMPLATE = [
  '_id', '_rev', '_attachments', '_conflicts',
  'createdBy', 'collectedAt', 'deviceId', 'uploadDatetime',
  'tangerineModifiedByUserId', 'tangerineModifiedOn', 'complete', 'lastModified'
]

/** Strip a template down to the inert skeleton an imported record may be built on. */
function skeletonFrom (template) {
  const skeleton = JSON.parse(JSON.stringify(template || {}))
  for (const field of NOT_INHERITED_FROM_TEMPLATE) delete skeleton[field]
  return skeleton
}

/** Every input in a response, flattened, with the item it belongs to. */
function eachInput (doc) {
  const found = []
  for (const item of (doc.items || [])) {
    for (const input of (item.inputs || [])) found.push({ item, input })
  }
  return found
}

/**
 * Is this input's value an option array (`[{name, value: 'on'}]`, radio/checkboxes) rather than a scalar?
 * A scalar assignment destroys the input's shape, so this difference must be honoured.
 */
function isOptionArray (value) {
  return Array.isArray(value) && value.some(entry => entry && typeof entry === 'object' && 'name' in entry)
}

/**
 * The option array a TEMPLATE declares for an input, or null. The template, not a stored document, is the
 * authority on shape (a bad write may have replaced an array with a string).
 */
function optionArrayFrom (template, name) {
  if (!template) return null
  for (const { input } of eachInput(template)) {
    if (input.name === name && isOptionArray(input.value)) return input.value
  }
  return null
}

/** The option names an option-array input offers, in order. */
function optionNamesOf (value) {
  return isOptionArray(value) ? value.filter(entry => entry && entry.name !== undefined).map(entry => String(entry.name)) : []
}

/**
 * Select one option of an option-array input by name, clearing the others.
 *
 * @returns {boolean} whether an option of that name existed. FALSE MUST NOT BE IGNORED -- returning
 *   quietly here is how `gender: "F"` became a record with nothing selected on 167 children.
 */
function selectOption (input, wanted) {
  const target = String(wanted)
  if (!optionNamesOf(input.value).includes(target)) return false
  for (const option of input.value) {
    if (!option || typeof option !== 'object') continue
    option.value = String(option.name) === target ? 'on' : ''
  }
  return true
}

/** Whether a template declares an input of this name at all, whatever its shape. */
function templateHasInput (template, name) {
  if (!template) return false
  return eachInput(template).some(({ input }) => input.name === name)
}

/**
 * Copy an input the template declares into a document that lacks it (a field added to the form after the
 * records exist). Only the named input is grafted, never its siblings.
 * @returns {boolean} whether the template had it to give
 */
function graftInputFromTemplate (doc, name, template) {
  const source = eachInput(template || {}).find(({ input }) => input.name === name)
  if (!source) return false
  const input = JSON.parse(JSON.stringify(source.input))
  doc.items = doc.items || []
  const host = doc.items.find(item => item && item.id === source.item.id)
  if (host) {
    host.inputs = host.inputs || []
    host.inputs.push(input)
    return true
  }
  const item = JSON.parse(JSON.stringify(source.item))
  item.inputs = [input]
  doc.items.push(item)
  return true
}

/**
 * Set an input's value by name; with a `template`, a missing input is grafted first (`graftInputFromTemplate`).
 * @returns {{found: boolean, unmatchedOption: boolean, options: string[], grafted: boolean}} `found`: the input existed
 *   or could be grafted; `unmatchedOption`: it takes options and none matches the value supplied.
 */
function setInputValue (doc, name, value, template = null) {
  let found = false
  let unmatchedOption = false
  let options = []
  let grafted = false
  const fromTemplate = optionArrayFrom(template, name)
  if (template && !eachInput(doc).some(({ input }) => input.name === name)) {
    grafted = graftInputFromTemplate(doc, name, template)
  }
  for (const { input } of eachInput(doc)) {
    if (input.name !== name) continue
    found = true
    // Restore a destroyed option array: only the template still knows the field has options, not the damaged document.
    if (!isOptionArray(input.value) && fromTemplate) {
      input.value = JSON.parse(JSON.stringify(fromTemplate))
    }
    if (isOptionArray(input.value)) {
      options = optionNamesOf(input.value)
      // An empty value clears the group rather than failing to match nothing.
      if (value === '' || value === null || value === undefined) {
        for (const option of input.value) if (option && typeof option === 'object') option.value = ''
        continue
      }
      if (!selectOption(input, value)) unmatchedOption = true
      continue
    }
    input.value = value
  }
  return { found, unmatchedOption, options, grafted }
}

/**
 * The geographic map `{Region: id, District: id, School: id}` for a document: ids only, never labels.
 * @param {Array<{level: string, id: string}>} path - root-first
 */
function locationMapFrom (path = []) {
  const map = {}
  for (const node of path) {
    if (node && node.level && node.id) map[node.level] = node.id
  }
  return map
}

/**
 * Build a student core.
 *
 * @param {object} args
 * @param {object} args.template        - a generated `TangyFormResponse` for the identity form
 * @param {object} args.coreFields      - the row's core fields, already split by the field policy
 * @param {string} args.sisId           - the row's `sourcedId`
 * @param {string} args.createdBy       - the roster-import service account's profile `_id`
 * @param {string} args.groupId
 * @param {Array}  [args.locationPath]  - resolved geographic path, root-first
 * @param {string} [args.importRunId]
 * @param {number} [args.now]
 * @param {() => string} [args.newId]   - injectable id generator, for tests
 * @returns {{doc: object, findings: Array<{code: string, field: string}>}}
 */
function buildStudentCore ({
  template, coreFields = {}, sisId, startingGroup, createdBy, groupId,
  locationPath = [], importRunId, now = Date.now(), newId = uuidV4
}) {
  if (!template) throw new Error('roster: a response template is required to build a student core')
  if (!createdBy) {
    // Refusing here rather than writing an unattributed record: `createdBy` cannot be backfilled after
    // the fact, and a record nobody can resolve reaches nobody, silently.
    throw new Error('roster: a createdBy profile id is required -- install the roster-import service account')
  }

  const doc = skeletonFrom(template)
  const findings = []

  // Random `_id`, never derived from `sisId`: ministries correct and recycle their own identifiers
  // (docs/roster/04-FIELD-INVENTORY.md), so a derived id would collide with a different child.
  doc._id = newId()
  doc.groupId = groupId
  doc.startDatetime = (new Date(now)).toLocaleString()
  doc.startUnixtime = now

  for (const [name, value] of Object.entries(coreFields)) {
    const { found, unmatchedOption, options } = setInputValue(doc, name, value)
    if (!found) {
      findings.push({
        code: 'FIELD_NOT_IN_TEMPLATE',
        field: name,
        message: `The identity form has no input named "${name}", so the value was not written. ` +
          'Either the field policy names a field this form does not collect, or the template is stale.'
      })
      continue
    }
    if (unmatchedOption) {
      // Reported, and reported as a REFUSAL upstream, because the alternative is a field that is blank on
      // every affected child while the import calls itself successful.
      findings.push({
        code: 'OPTION_VALUE_UNMAPPED',
        field: name,
        value,
        options,
        message: `"${name}" is a list of fixed options, and "${value}" is not one of them ` +
          `(${options.map(option => `"${option}"`).join(', ')}). Map each value in your file to one of ` +
          'the form\'s options -- writing it unmapped would leave the field empty on every one of these ' +
          'records.'
      })
    }
  }

  applyLocation(doc, locationPath)
  if (sisId) doc.sisId = sisId

  // The curriculum group she starts in: a document field, not a form input (`classes.js` reads it directly).
  // Not `classId` (where she is now; only the placement log moves that). Blank means every group her stream names.
  if (startingGroup) doc.rosterStartingGroup = startingGroup

  // The three flags, each doing one job:
  doc.rosterOwned = true          // the write guard -- no device may change or delete it
  doc.rosterStudentCore = true    // what the reconciler selects on; true of teacher-created cores too
  doc.createdBy = createdBy       // who wrote it: the service account, honestly

  // Empty, and NOT computed here. Delivery is the reconciler's job and it needs every case to compute
  // the union; an importer that guessed would write a confidently partial array. Until it runs, the core
  // reaches nobody -- which is the correct failure, and `ACCESS_IDS_DRIFT` reports it.
  doc.accessUserIds = []

  if (importRunId) doc.importRunId = importRunId

  return { doc, findings }
}

/**
 * Build a student annex: one per student, shared, not `rosterOwned` (teachers edit it).
 * `accessUserIds` starts empty and the reconciler fills it.
 */
function buildStudentAnnex ({
  template, annexFields = {}, annexOf, createdBy, groupId,
  locationPath = [], importRunId, now = Date.now(), newId = uuidV4
}) {
  if (!annexOf) throw new Error('roster: an annex must name the student core it annexes')
  const { doc, findings } = buildStudentCore({
    template, coreFields: annexFields, createdBy, groupId, locationPath, importRunId, now, newId
  })
  doc.annexOf = annexOf
  // The annex is a teacher's document. Marking it roster-owned would refuse the writes it exists for.
  delete doc.rosterOwned
  delete doc.rosterStudentCore
  return { doc, findings }
}

/**
 * What an import would change on an existing core, diffed by input (not document) so a mis-mapped column shows.
 * @returns {Array<{field: string, from: *, to: *}>}
 */
/**
 * Write the place onto a document: the doc-level map (sync routes on it) AND the tangy-location input
 * (rendered and exported). Both halves are load-bearing; shared by the create and update paths.
 */
function applyLocation (doc, locationPath = []) {
  if (!locationPath.length) return
  doc.location = locationMapFrom(locationPath)
  setInputValue(doc, 'location', locationPath.map(node => ({
    level: node.level, value: node.id, label: node.label
  })))
}

/** The ids of a stored location input, in order, for comparing a place without comparing labels. */
function locationIdsOf (value) {
  if (!Array.isArray(value)) return []
  return value.map(node => String((node && (node.value !== undefined ? node.value : node.id)) || ''))
}

/**
 * Whether a document's stored place differs from the one this import resolved, so a location-only repair
 * is not counted `unchanged`.
 */
function locationDiffers (existingDoc, locationPath = []) {
  if (!locationPath.length) return false
  const wanted = locationPath.map(node => String(node.id))
  // Only when the form HAS the input. A form without one can never satisfy the comparison, so demanding
  // it would report a change on every re-import forever -- the same trap as diffing an option input by
  // its whole array. The map below is the half that every form has.
  const input = eachInput(existingDoc).find(({ input }) => input.name === 'location')
  if (input) {
    const storedIds = locationIdsOf(input.input.value)
    if (storedIds.join('>') !== wanted.join('>')) return true
  }
  // The map can drift from the input independently -- earlier imports wrote one and not the other.
  const storedMap = existingDoc.location || {}
  const wantedMap = locationMapFrom(locationPath)
  return JSON.stringify(storedMap) !== JSON.stringify(wantedMap)
}

function diffStudentCore (existingDoc, coreFields = {}, { locationPath = [], template = null, startingGroup } = {}) {
  const current = new Map(eachInput(existingDoc).map(({ input }) => [input.name, input.value]))
  const changes = []
  // A document field must be diffed explicitly: the loop below walks form inputs only, so a corrected
  // value would otherwise count as `unchanged` and never land.
  if (startingGroup && String(existingDoc.rosterStartingGroup || '') !== String(startingGroup)) {
    changes.push({
      field: 'startingGroup',
      from: existingDoc.rosterStartingGroup || '(none)',
      to: startingGroup
    })
  }
  if (locationDiffers(existingDoc, locationPath)) {
    const input = eachInput(existingDoc).find(({ input }) => input.name === 'location')
    const storedIds = locationIdsOf(input && input.input.value)
    changes.push({
      field: 'location',
      from: storedIds.length ? storedIds.join(' > ') : '(empty)',
      to: locationPath.map(node => node.label || node.id).join(' > ')
    })
  }
  for (const [name, value] of Object.entries(coreFields)) {
    if (!current.has(name)) {
      // No such input on the record: if the form declares one it is about to be grafted, so this is a change;
      // otherwise `applyToExistingCore` reports `FIELD_NOT_IN_TEMPLATE`.
      if (templateHasInput(template, name)) {
        changes.push({ field: name, from: '(not on the record)', to: value })
      }
      continue
    }
    const stored = current.get(name)
    // An option input's stored value is the whole option array, so comparing it to "1" as a string would
    // differ every time and report a change on every re-import forever. Compare the SELECTED option.
    const from = isOptionArray(stored) ? selectedOptionOf(stored) : stored
    const same = String(from === undefined || from === null ? '' : from) === String(value)
    // A field the form renders as options but stored as a bare string is broken even if the text matches;
    // report it as a change.
    const shapeIsBroken = !isOptionArray(stored) && !!optionArrayFrom(template, name)
    if (same && !shapeIsBroken) continue
    changes.push({
      field: name,
      from: shapeIsBroken ? `${from} (stored as text, not a choice)` : from,
      to: value
    })
  }
  return changes
}

/** The option name currently selected in an option-array value, or '' when none is. */
function selectedOptionOf (value) {
  const chosen = (Array.isArray(value) ? value : []).find(option => option && option.value === 'on')
  return chosen ? String(chosen.name) : ''
}

/**
 * Apply core fields onto an existing core. Never touches its flags or ids.
 * Returns findings too: an unmatched option on update is the same defect as on create.
 * @returns {{doc: object, findings: Array}}
 */
function applyToExistingCore (existingDoc, coreFields = {}, { locationPath = [], template = null, startingGroup } = {}) {
  const doc = JSON.parse(JSON.stringify(existingDoc))
  const findings = []
  applyLocation(doc, locationPath)
  // Written only when the caller passes one. `students.js` withholds it under `startingGroupPolicy: 'keep'`,
  // so the policy is enforced by not being handed the value rather than by a second rule here.
  if (startingGroup) doc.rosterStartingGroup = startingGroup
  for (const [name, value] of Object.entries(coreFields)) {
    const { found, unmatchedOption, options } = setInputValue(doc, name, value, template)
    // Reported here as well as on the create path. It was missing, so a column the form does not collect
    // was dropped from an EXISTING record in silence -- the one case where the operator has no "created"
    // count to make them look.
    if (!found) {
      findings.push({
        code: 'FIELD_NOT_IN_TEMPLATE',
        field: name,
        message: `The identity form has no input named "${name}", so the value was not written. ` +
          'Either the field policy names a field this form does not collect, or the template is stale.'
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
          `(${options.map(option => `"${option}"`).join(', ')}). Map each value in your file to one of ` +
          'the form\'s options.'
      })
    }
  }
  return { doc, findings }
}

/**
 * The value an annex input currently holds, as a comparable string.
 *
 * Option arrays compare by their selected option, for the same reason the core diff does: comparing the
 * whole array to a string would report a change on every re-import forever.
 */
function annexValueOf (stored) {
  const value = isOptionArray(stored) ? selectedOptionOf(stored) : stored
  return String(value === undefined || value === null ? '' : value)
}

/**
 * What an import would do to an existing annex: the file is authoritative, a differing value is replaced
 * and reported (`ANNEX_VALUE_REPLACED`). `splitRow` dropping blank cells is the only guard against a sparse
 * file wiping contact numbers; do not relax it without replacing it.
 * @returns {{changes: Array<{field: string, from: *, to: *}>, replaced: Array<{field: string, stored: *, supplied: *}>}}
 */
function diffStudentAnnex (existingDoc, annexFields = {}, { template = null } = {}) {
  const current = new Map(eachInput(existingDoc).map(({ input }) => [input.name, input.value]))
  const changes = []
  const replaced = []
  for (const [name, value] of Object.entries(annexFields)) {
    const present = current.has(name)
    if (!present && !templateHasInput(template, name)) continue
    const stored = present ? annexValueOf(current.get(name)) : ''
    if (stored === String(value)) continue
    if (stored !== '') replaced.push({ field: name, stored, supplied: value })
    changes.push({
      field: name,
      from: stored !== '' ? stored : (present ? '(empty)' : '(not on the record)'),
      to: value
    })
  }
  return { changes, replaced }
}

/**
 * Write the file's contact values onto an existing annex, replacing what is there; the set written is
 * exactly `diffStudentAnnex().changes`, so preview and apply share one rule.
 */
function applyToExistingAnnex (existingDoc, annexFields = {}, { locationPath = [], template = null } = {}) {
  const doc = JSON.parse(JSON.stringify(existingDoc))
  const findings = []
  const { changes } = diffStudentAnnex(existingDoc, annexFields, { template })
  const writable = new Set(changes.map(change => change.field))
  // The place still follows the core: an annex whose child was re-placed has to move with them, and that
  // is not a value the teacher owns.
  applyLocation(doc, locationPath)
  for (const [name, value] of Object.entries(annexFields)) {
    if (!writable.has(name)) continue
    const { unmatchedOption, options } = setInputValue(doc, name, value, template)
    if (unmatchedOption) {
      findings.push({
        code: 'OPTION_VALUE_UNMAPPED',
        field: name,
        value,
        options,
        message: `"${name}" is a list of fixed options, and "${value}" is not one of them ` +
          `(${options.map(option => `"${option}"`).join(', ')}). Map each value in your file to one of ` +
          'the form\'s options.'
      })
    }
  }
  return { doc, findings }
}

/**
 * The subject form-ids a class is bound to: the `name` of each checked option of its `curriculum`
 * `tangy-checkboxes` (a bare array of ids or a single string is also handled).
 * @returns {string[]} the checked subject form-ids, in order.
 */
function curriculumFormIds (klass) {
  const entry = eachInput(klass).find(({ input }) => input.name === 'curriculum')
  const value = entry ? entry.input.value : undefined
  if (Array.isArray(value)) {
    return value
      .map(option => (option && typeof option === 'object')
        ? (option.value === 'on' || option.value === true ? String(option.name || '') : '')
        : String(option === undefined || option === null ? '' : option))
      .map(id => id.trim())
      .filter(Boolean)
  }
  const scalar = String(value === undefined || value === null ? '' : value).trim()
  return scalar === '' ? [] : [scalar]
}

module.exports = {
  NOT_INHERITED_FROM_TEMPLATE,
  skeletonFrom,
  eachInput,
  curriculumFormIds,
  setInputValue,
  locationMapFrom,
  // Shared with the teacher import: a teacher's identity record is a `user-profile` response, built from
  // a template and placed by the same rules. The place must be written to BOTH halves there too.
  applyLocation,
  locationDiffers,
  locationIdsOf,
  isOptionArray,
  optionArrayFrom,
  selectedOptionOf,
  templateHasInput,
  graftInputFromTemplate,
  buildStudentCore,
  buildStudentAnnex,
  diffStudentCore,
  applyToExistingCore,
  diffStudentAnnex,
  applyToExistingAnnex
}
