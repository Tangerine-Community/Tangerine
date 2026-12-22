/**
 * Stores add-on generated templates as `roster-template:<formId>`; an upload is untrusted input.
 * Must match the URL formId, provenance fields are stripped, and `templateListItem` is refused
 * anywhere (it is eval'd on devices). Cache key = formId + hash of form.html + release uuid.
 */

const crypto = require('crypto')
const { getOrNull } = require('../../../util/couch-docs')

const { NOT_INHERITED_FROM_TEMPLATE } = require('./student-core')

const ID_PREFIX = 'roster-template:'

function templateDocId (formId) {
  return `${ID_PREFIX}${formId}`
}

/** Stable fingerprint of what the template was built from. */
function fingerprint ({ formHtml = '', releaseUuid = '' } = {}) {
  return crypto.createHash('sha256').update(`${releaseUuid}::${formHtml}`).digest('hex').slice(0, 32)
}

/** Recursively: does any object in here carry a `templateListItem`? */
function containsTemplateListItem (value) {
  if (Array.isArray(value)) return value.some(containsTemplateListItem)
  if (value && typeof value === 'object') {
    if (Object.prototype.hasOwnProperty.call(value, 'templateListItem')) return true
    return Object.values(value).some(containsTemplateListItem)
  }
  return false
}

/**
 * Validate and normalise an uploaded template.
 *
 * @returns {{ok: true, template: object}|{ok: false, code: string, message: string}}
 */
function validateTemplate (formId, uploaded) {
  if (!uploaded || typeof uploaded !== 'object' || Array.isArray(uploaded)) {
    return { ok: false, code: 'TEMPLATE_MALFORMED', message: 'Expected a TangyFormResponse object.' }
  }
  if (!uploaded.form || uploaded.form.id !== formId) {
    return {
      ok: false,
      code: 'TEMPLATE_FORM_MISMATCH',
      message: `This template is for form "${uploaded.form && uploaded.form.id}", not "${formId}". ` +
        'Storing it would build imported records on the wrong form\'s shape.'
    }
  }
  if (!Array.isArray(uploaded.items) || uploaded.items.length === 0) {
    return {
      ok: false,
      code: 'TEMPLATE_EMPTY',
      message: 'The template has no items. A response built by tangy-form that was never opened has no ' +
        'inputs -- see docs/roster/07-TEMPLATES.md for the recipe that avoids this.'
    }
  }
  const inputCount = uploaded.items.reduce((n, item) => n + ((item.inputs || []).length), 0)
  if (inputCount === 0) {
    return {
      ok: false,
      code: 'TEMPLATE_NO_INPUTS',
      message: 'The template has items but no inputs, which is what a form nobody navigated looks like. ' +
        'Nothing could be filled in, so every imported record would be blank.'
    }
  }
  if (containsTemplateListItem(uploaded)) {
    return {
      ok: false,
      code: 'TEMPLATE_LIST_ITEM_REFUSED',
      message: 'This payload carries a `templateListItem`, which is eval\'d on the device. It is authored ' +
        'in a case definition and never imported. Refusing the upload rather than stripping it.'
    }
  }

  const template = JSON.parse(JSON.stringify(uploaded))
  for (const field of NOT_INHERITED_FROM_TEMPLATE) delete template[field]
  // A template's own location is whoever generated it standing wherever they were. Every imported record
  // gets its location from its row.
  delete template.location

  return { ok: true, template }
}

/**
 * Reduce an uploaded options map to `{inputName: [{value, label}]}` of strings; sanitised, not
 * refused, so a malformed entry costs only its dropdown. Writes still re-check every value.
 */
function sanitizeOptions (options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return {}
  const clean = {}
  for (const [name, list] of Object.entries(options)) {
    if (!Array.isArray(list) || list.length === 0) continue
    const entries = list
      .filter(entry => entry && typeof entry === 'object' && entry.value !== undefined && entry.value !== null)
      .map(entry => ({
        value: String(entry.value),
        label: String(entry.label === undefined ? entry.value : entry.label)
      }))
    if (entries.length) clean[String(name)] = entries
  }
  return clean
}

/**
 * Store a template. Idempotent -- an unchanged upload does not churn the `_rev`.
 *
 * @returns {Promise<{outcome: 'created'|'updated'|'unchanged', _id: string, fingerprint: string}>}
 */
async function putTemplate (db, formId, uploaded, { formHtml, releaseUuid, actor, options } = {}) {
  const validated = validateTemplate(formId, uploaded)
  if (!validated.ok) {
    const error = new Error(validated.message)
    error.code = validated.code
    error.badRequest = true
    throw error
  }

  const _id = templateDocId(formId)
  const wanted = {
    _id,
    type: 'roster-template',
    formId,
    fingerprint: fingerprint({ formHtml, releaseUuid }),
    releaseUuid,
    template: validated.template,
    // The form's fixed choices, read from its markup by the add-on. Stored so the mapping screen can
    // offer the options a field actually accepts, and so an unmapped value can be refused rather than
    // written as a blank. Sanitised, not trusted: it is uploaded input like the template itself.
    optionsByInput: sanitizeOptions(options),
    generatedBy: actor,
    // Not `rosterOwned`: this is server-side machinery, and no device pulls it. Marking it would put a
    // non-record document behind a guard written for identity records.
    generatedAt: Date.now()
  }

  const existing = await getOrNull(db, _id)

  if (!existing) {
    await db.put(wanted)
    return { outcome: 'created', _id, fingerprint: wanted.fingerprint }
  }

  // Compare everything the screen and writer read, not just the fingerprint, or a re-store with
  // new `optionsByInput` reports `unchanged` and discards the options.
  const same = existing.fingerprint === wanted.fingerprint &&
    JSON.stringify(existing.template) === JSON.stringify(wanted.template) &&
    JSON.stringify(existing.optionsByInput || {}) === JSON.stringify(wanted.optionsByInput)
  if (same) return { outcome: 'unchanged', _id, fingerprint: wanted.fingerprint }

  await db.put(Object.assign({}, wanted, { _rev: existing._rev }))
  return { outcome: 'updated', _id, fingerprint: wanted.fingerprint }
}

/**
 * Read a template, or throw a message that says what to do about it.
 *
 * An import cannot proceed without one, and it must say so plainly: the alternative is inventing a
 * document shape, which produces records that look right and read wrong.
 */
async function requireTemplate (db, formId) {
  const doc = await getOrNull(db, templateDocId(formId))
  if (!doc) {
    const missing = new Error(
      `No response template stored for form "${formId}". Generate it from the roster add-on first -- ` +
      'the importer builds records from a template tangy-form produced, it does not invent the shape.'
    )
    missing.code = 'TEMPLATE_MISSING'
    missing.badRequest = true
    throw missing
  }
  return doc
}

module.exports = {
  ID_PREFIX,
  templateDocId,
  fingerprint,
  containsTemplateListItem,
  validateTemplate,
  putTemplate,
  requireTemplate
}
