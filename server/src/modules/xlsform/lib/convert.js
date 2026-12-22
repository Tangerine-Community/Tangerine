// The XLSForm conversion service: one workbook in, one checked form.html out,
// and back. Sits between the xlsform routes and the engine. Imported workbooks
// are untrusted; the form.html runs on tablets, so everything that reaches it
// is either whitelisted here (review choices, form id) or escaped by the
// engine, and the result goes through the shared writer's inspect().
//
// Converts only: the one filesystem read is groupLanguages(). Callers convert
// files one at a time (checkZip inflates up to the total budget per file).
//
// Callers: the xlsform import and export routes (Tasks 5, 6); convert.spec.js.
const fs = require('fs')
const path = require('path')
const { checkZip, checkShape } = require('./workbook-guard.js')
const { readWorkbook } = require('./engine/xlsform/read.js')
const { buildWorkbook } = require('./engine/xlsform/write.js')
const { buildForm, languagesOf, elementFor, markupFree } = require('./engine/tangerine/write.js')
const { readForm } = require('./engine/tangerine/read.js')
const { suggestions, applyConsent } = require('./engine/suggest.js')
const { lookup, XLS_NAME } = require('./engine/map.js')
const { EDITOR_ELEMENTS, GRID_ELEMENTS, GRID_FIELDS, LANG_MODES } = require('./engine/options.js')
const { inspect, unknownElements, pickId, setRootId, CopyError } = require('../../../forms/group-form-writer.js')
const { isRegisteredElement } = require('../../../forms/elements.js')
const { isSafeCallerDocId } = require('../../../util/safe-names.js')

class ConvertError extends Error {
  constructor (code, message) {
    super(message)
    this.name = 'ConvertError'
    this.code = code
  }
}

const badChoices = (message) => { throw new ConvertError('BAD_CHOICES', message) }

// --- review choices ---------------------------------------------------------

const CHOICE_KEYS = ['consent', 'overrides', 'grids', 'langMode', 'language', 'title']

// The limits of the standalone review's grid panel (review.js gridPanel).
const GRID_RULES = {
  columns: (v) => Number.isInteger(v) && v >= 1 && v <= 12,
  duration: (v) => Number.isSafeInteger(v) && v >= 1,
  autoStop: (v) => Number.isInteger(v) && v >= 0 && v <= 99,
  autoStopMode: (v) => v === 'consecutive' || v === 'first'
}

// A language code as Tangerine names them: en, es_gt, JO_ar, faprs.
const LANGUAGE = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/

const isPlainObject = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype

/**
 * Strict: anything not listed is refused, never ignored. Override values come
 * only from EDITOR_ELEMENTS -- the engine writes '<' + element verbatim.
 * Returns null-prototype maps, so a row named "constructor" reads no Object
 * method in the engine.
 */
function validateChoices (choices, rowNames) {
  if (choices == null) choices = {}
  if (!isPlainObject(choices)) badChoices('choices must be an object')
  for (const key of Object.keys(choices)) {
    if (!CHOICE_KEYS.includes(key)) badChoices(`unknown choice "${key}"`)
  }
  const row = (name, what) => {
    if (!rowNames.has(name)) badChoices(`${what} names "${name}", which is not a question in the survey sheet`)
  }

  const consent = choices.consent === undefined ? [] : choices.consent
  if (!Array.isArray(consent)) badChoices('consent must be a list of question names')
  for (const name of consent) {
    if (typeof name !== 'string') badChoices('consent must be a list of question names')
    row(name, 'consent')
  }

  const overrides = Object.create(null)
  const givenOverrides = choices.overrides === undefined ? {} : choices.overrides
  if (!isPlainObject(givenOverrides)) badChoices('overrides must be an object')
  for (const [name, element] of Object.entries(givenOverrides)) {
    row(name, 'an override')
    if (!EDITOR_ELEMENTS.includes(element)) badChoices(`override for "${name}" is not an element the editor offers`)
    overrides[name] = element
  }

  const grids = Object.create(null)
  const givenGrids = choices.grids === undefined ? {} : choices.grids
  if (!isPlainObject(givenGrids)) badChoices('grids must be an object')
  for (const [name, grid] of Object.entries(givenGrids)) {
    row(name, 'a grid setting')
    if (!isPlainObject(grid)) badChoices(`grid settings for "${name}" must be an object`)
    for (const [field, value] of Object.entries(grid)) {
      if (!GRID_FIELDS.includes(field)) badChoices(`unknown grid setting "${field}"`)
      if (!GRID_RULES[field](value)) badChoices(`grid setting ${field} for "${name}" is out of range`)
    }
    grids[name] = { ...grid }
  }

  const langMode = choices.langMode === undefined ? 'tlang' : choices.langMode
  if (!LANG_MODES.some((m) => m.id === langMode)) badChoices('unknown language mode')

  const language = choices.language === undefined ? null : choices.language
  if (language !== null && !(typeof language === 'string' && LANGUAGE.test(language))) {
    badChoices('language must be a language code')
  }

  // The form title the person sets on import; null when none was given.
  const title = choices.title === undefined ? null : choices.title
  if (title !== null && !(typeof title === 'string' && title.trim() !== '' && title.length <= 200)) {
    badChoices('title must be text of 1 to 200 characters')
  }

  return { consent: [...new Set(consent)], overrides, grids, langMode, language, title: title === null ? null : title.trim() }
}

// --- ids and languages ------------------------------------------------------

/**
 * settings.form_id / id_string arrive raw from the workbook. Lowercased; any
 * run of characters outside [a-z0-9_-] becomes one '-'; leading - and _ and
 * trailing - are dropped (no CouchDB _ namespace); at most 100 characters.
 * Empty, or anything isSafeCallerDocId still refuses, is 'form'.
 */
function normaliseId (raw) {
  const id = String(raw == null ? '' : raw).toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-')
    .replace(/^[-_]+/, '').slice(0, 100).replace(/-+$/, '')
  return id && isSafeCallerDocId(id) ? id : 'form'
}

/**
 * The language codes the group has translation files for, from
 * <clientDir>/translations.json ([{ label, languageCode, languageDirection }],
 * copied into every group at creation). Missing or unreadable: English only,
 * the client's built-in default.
 */
function groupLanguages (clientDir) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(clientDir, 'translations.json'), 'utf8'))
    if (Array.isArray(list)) return list.map((l) => l && l.languageCode).filter((c) => typeof c === 'string' && c !== '')
  } catch (e) { /* fall through to the default */ }
  return ['en']
}

// --- import -----------------------------------------------------------------

/**
 * @param {Buffer} buffer the uploaded .xlsx
 * @param {object|undefined} choices { consent?, overrides?, grids?, langMode?, language? }
 * @param {{ takenIds: Set<string>, takenLists?: Set<string>, groupLanguages: string[], fileName?: string }} ctx
 * @throws GuardError, or ConvertError NO_SURVEY | UNREADABLE | BAD_CHOICES | FORM_REFUSED
 */
async function importWorkbook (buffer, choices, { takenIds, takenLists, groupLanguages: languages, fileName }) {
  checkZip(buffer)
  let parsed
  try {
    parsed = await readWorkbook(buffer)
  } catch (e) {
    if (e.code === 'NO_SURVEY') throw new ConvertError('NO_SURVEY', e.message)
    throw new ConvertError('UNREADABLE', 'the workbook could not be read: ' + e.message)
  }
  checkShape(parsed)

  const rowNames = new Set(parsed.survey.map((r) => r.name).filter((n) => typeof n === 'string' && n !== ''))
  const applied = validateChoices(choices, rowNames)

  // Same order as the standalone review (review.js:198-210): consent rewrites
  // the rules first, then the form is built with every other choice.
  let survey = parsed.survey
  for (const name of applied.consent) {
    try {
      survey = applyConsent(survey, parsed.choices, name).survey
    } catch (e) {
      throw new ConvertError('BAD_CHOICES', `"${name}" cannot be a consent question: ${e.message}`)
    }
    applied.overrides[name] = 'tangy-consent'
  }

  // The title: the person's, else the workbook's, else the file name (a downloaded workbook may have no
  // title in its settings sheet). The form id follows it when the workbook names no id.
  const stem = String(fileName || '').replace(/.xlsx$/i, '').trim()
  const formTitle = applied.title || parsed.settings.form_title || stem || null
  if (formTitle) parsed.settings = { ...parsed.settings, form_title: formTitle }

  let built
  try {
    built = buildForm({ ...parsed, survey }, {
      overrides: applied.overrides,
      grids: applied.grids,
      langMode: applied.langMode,
      language: applied.language || undefined,
      takenLists
    })
  } catch (e) {
    throw new ConvertError('UNREADABLE', 'the workbook could not be converted: ' + e.message)
  }

  const wantedId = normaliseId(built.formsJsonEntry.id)
  const plannedId = pickId(wantedId, takenIds)
  const formHtml = setRootId(built.html, plannedId)
  let $
  try {
    $ = inspect(formHtml)
  } catch (e) {
    if (e instanceof CopyError) throw new ConvertError('FORM_REFUSED', e.message)
    throw e
  }

  const workbookLanguages = languagesOf(parsed.survey)
  return {
    wantedId,
    plannedId,
    // forms.json's title is rendered as HTML (editor Forms list, PWA), like form.html's.
    title: markupFree(formTitle || wantedId),
    // The same, unescaped, for the review's Title box (the UI escapes it).
    formTitle: formTitle || wantedId,
    formHtml,
    report: built.report,
    locationLists: built.locationLists,
    suggestions: suggestions(parsed.survey, parsed.choices),
    options: {
      elements: EDITOR_ELEMENTS,
      gridElements: GRID_ELEMENTS,
      gridFields: GRID_FIELDS,
      langModes: LANG_MODES,
      languages: workbookLanguages,
      // The rows a review can override, with the element each becomes by default.
      rows: parsed.survey
        .map((row) => ({ row, entry: lookup(row.type) }))
        .filter(({ row, entry }) => entry.element && XLS_NAME.test(row.name || ''))
        .map(({ row, entry }) => ({ row: row.__row, name: row.name, type: row.type, element: elementFor(row, entry) }))
    },
    // A t-lang label in a language the group has no translation file for is a
    // blank screen; plain-text modes need no translation file at all.
    missingLanguages: applied.langMode === 'tlang' ? workbookLanguages.filter((l) => !languages.includes(l)) : [],
    unknownElements: unknownElements($, { has: isRegisteredElement }),
    choicesApplied: {
      consent: applied.consent,
      overrides: { ...applied.overrides },
      grids: { ...applied.grids },
      langMode: applied.langMode,
      language: applied.language,
      title: applied.title
    }
  }
}

// --- export -----------------------------------------------------------------

/**
 * @returns {Promise<{ buffer: Buffer, report: Array }>} the .xlsx. Every cell
 *   the engine writes is a string, never a formula (convert.spec.js pins it).
 * @throws ConvertError UNREADABLE when the html is not a Tangerine form
 */
async function exportForm (formHtml) {
  let parsed
  try {
    parsed = readForm(formHtml)
  } catch (e) {
    throw new ConvertError('UNREADABLE', e.message)
  }
  return { buffer: Buffer.from(await buildWorkbook(parsed)), report: parsed.report }
}

module.exports = { importWorkbook, exportForm, groupLanguages, normaliseId, ConvertError }
