/**
 * The shared writer for forms that land in a group's client folder (Form Library copies, XLSForm
 * imports). Inspect/plan helpers and the write itself live here; the callers only plan.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const cheerio = require('cheerio')
const { isSafeCallerDocId } = require('../util/safe-names.js')
const editorPresence = require('../routes/editor-presence.js')
const { writeFormsList } = require('./forms-list.js')

const { createSerializer } = require('../../../shared/util/serialise.js')

/** Copies into one group run one at a time. One that cannot get its turn in time is told BUSY (try again), never parked. */
const serialised = createSerializer()

const readForms = (clientDir) => JSON.parse(fs.readFileSync(path.join(clientDir, 'forms.json'), 'utf8'))

/** Ids a copy may not take: every forms.json id and every folder already in the client dir. */
function takenIds (clientDir) {
  const ids = new Set(readForms(clientDir).map(f => f.id))
  for (const d of fs.readdirSync(clientDir, { withFileTypes: true })) if (d.isDirectory()) ids.add(d.name)
  return ids
}

/** `dir/name` where name is one plain segment; anything that could land elsewhere is refused. */
function child (dir, name) {
  const target = path.resolve(dir, name)
  if (typeof name !== 'string' || !name || name !== path.basename(name) || name === '.' || name === '..' ||
      path.dirname(target) !== path.resolve(dir)) {
    throw new CopyError('UNSAFE_PATH', `refusing to write ${JSON.stringify(name)} outside ${path.basename(dir)}`)
  }
  return target
}

function writeCopy (clientDir, { formId, formHtml, media, entry }) {
  // Checked up front, before anything is written, so a refusal leaves no partial copy.
  const formDir = child(clientDir, formId)
  const mediaFiles = media.map(({ fileName, buffer }) => ({ file: child(path.join(clientDir, 'media'), fileName), buffer }))
  const written = []
  try {
    try { fs.mkdirSync(formDir) } catch (e) {
      if (e.code === 'EEXIST') throw new CopyError('ID_TAKEN', `form id ${formId} was taken during the copy`)
      throw e
    }
    written.push(formDir)
    fs.mkdirSync(path.join(clientDir, 'media'), { recursive: true })
    for (const { file, buffer } of mediaFiles) {
      fs.writeFileSync(file, buffer, { flag: 'wx' })
      written.push(file)
    }
    fs.writeFileSync(path.join(formDir, 'form.html'), formHtml, { flag: 'wx' })

    const forms = readForms(clientDir)
    if (forms.some(f => f.id === formId)) throw new CopyError('ID_TAKEN', `form id ${formId} was taken during the copy`)
    writeFormsList(path.join(clientDir, 'forms.json'), [...forms, entry])
  } catch (e) {
    for (const p of written.reverse()) fs.rmSync(p, { recursive: true, force: true })
    throw e
  }
}

const BANNED_ELEMENTS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'link', 'meta'])
const OPEN_TAG = /<tangy-form\b(?:[^>"']|"[^"]*"|'[^']*')*>/i
const ATTR = /\s+([^\s=>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g

class CopyError extends Error {
  constructor (code, message, extra = {}) {
    super(message)
    this.code = code
    Object.assign(this, extra)
  }
}
const refuse = (message) => { throw new CopyError('FORM_REFUSED', `form.html refused: ${message}`) }

const randomSuffix = () => crypto.randomBytes(8).readBigUInt64BE().toString(36).slice(-6).padStart(6, '0')

const isScriptUrl = (value) => /^(javascript|vbscript):|^data:text\/html/.test(value.replace(/[\s\u0000-\u001f]/g, '').toLowerCase())

/** Structural and content checks; throws a CopyError, else returns the parsed fragment. */
function inspect (html) {
  // `<!` covers comments (destroyed with everything after them on the editor round-trip), doctype and CDATA.
  if (html.includes('<!')) refuse('contains <! (comment, doctype or CDATA)')
  if (html.includes('<?')) refuse('contains a processing instruction')
  if (/<script\b/i.test(html)) refuse('contains a script element')

  const $ = cheerio.load(html, null, false)
  const roots = $.root().contents().toArray().filter(n => n.type !== 'text' || n.data.trim() !== '')
  if (roots.length !== 1 || roots[0].type !== 'tag' || roots[0].name !== 'tangy-form') refuse('needs exactly one root <tangy-form>')
  if ($('tangy-form').length !== 1) refuse('contains a nested <tangy-form>')

  checkElements($)
  return $
}

// tangy-form renders label, hint-text, error-text and similar attributes with innerHTML, so markup
// inside an attribute value (entity-encoded in the file, decoded by the parser) is markup on the
// tablet. Any value containing '<' is parsed and held to the same rules, to any depth.
function checkElements ($, depth = 0) {
  if (depth > 5) refuse('markup nested too deep inside attribute values')
  $('*').each((_, el) => {
    if (BANNED_ELEMENTS.has(el.name)) refuse(`contains a <${el.name}> element`)
    for (const [attribute, code] of Object.entries(el.attribs)) {
      if (/^on[a-z]/.test(attribute)) refuse(`native event handler ${attribute} on <${el.name}>`)
      if (attribute === 'srcdoc') refuse('srcdoc attribute')
      if (isScriptUrl(code)) refuse(`script url in ${attribute} on <${el.name}>`)
      if (typeof code === 'string' && code.includes('<')) {
        if (/<script/i.test(code) || code.includes('<!')) refuse(`script or comment markup in ${attribute} on <${el.name}>`)
        checkElements(cheerio.load(code, null, false), depth + 1)
      }
    }
  })
}

/**
 * Custom elements the destination client does not define. Listed for review, never refused: a
 * group's custom app or content set can define its own, which the static list cannot know.
 */
function unknownElements ($, registeredElements) {
  const names = new Set()
  $('*').each((_, el) => { if (el.name.includes('-') && !registeredElements.has(el.name)) names.add(el.name) })
  return [...names]
}

function setRootId (html, formId) {
  return html.replace(OPEN_TAG, (tag) => {
    let found = false
    const body = tag.slice('<tangy-form'.length).replace(ATTR, (match, name) => {
      if (name.toLowerCase() !== 'id') return match
      found = true
      return ` id="${formId}"`
    })
    return found ? `<tangy-form${body}` : `<tangy-form id="${formId}"${body}`
  })
}

/** Sets one attribute on the root tangy-form, on the original text: replaces every spelling of it (any case, any quotes) with one, or appends it. */
function setRootAttr (html, name, value) {
  const attr = ` ${name}="${String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
  return html.replace(OPEN_TAG, (tag) => {
    let found = false
    const body = tag.slice('<tangy-form'.length).replace(ATTR, (match, n) => {
      if (n.toLowerCase() !== name) return match
      if (found) return ''
      found = true
      return attr
    })
    if (found) return `<tangy-form${body}`
    const end = body.endsWith('/>') ? 2 : 1
    return `<tangy-form${body.slice(0, -end)}${attr}${body.slice(-end)}`
  })
}

function pickId (wanted, existingIds, suffix = randomSuffix) {
  if (!existingIds.has(wanted)) return wanted
  for (let i = 0; i < 5; i++) {
    const id = `${wanted}-${suffix()}`
    if (!existingIds.has(id) && isSafeCallerDocId(id)) return id
  }
  throw new CopyError('ID_EXHAUSTED', 'could not pick a free form id')
}

/**
 * A copy rewrites forms.json, and so does the editor. While anyone else has the group open in the
 * editor, a copy stops and says who (owner, 2026-11-13); checked again just before writing, since the
 * download can take minutes.
 */
function refuseWhileEditing (groupId, user) {
  const others = [...new Set(editorPresence.viewGroup(groupId).map(e => e.user).filter(u => u !== user))]
  if (others.length) {
    throw new CopyError('LOCKED', `${others.join(', ')} ${others.length === 1 ? 'has' : 'have'} this group open in the editor. ` +
      'Copy when they are done, so neither of you overwrites the other\'s changes to the form list; try again in a minute.')
  }
}

module.exports = { serialised, takenIds, writeCopy, inspect, unknownElements, pickId, setRootId, setRootAttr, OPEN_TAG, CopyError, refuse, randomSuffix, refuseWhileEditing }
