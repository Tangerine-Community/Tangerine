/**
 * The preview of a shared form: a print-out, never a render. Same shape as the editor's form
 * print-out (metadata, sections, questions with options) plus every script with its review level,
 * the copy checks and the size limit. Built on the server from the parsed markup, so no form code
 * runs anywhere -- the editor's own print-out renders the form to read it, which would run a
 * stranger's JavaScript in the admin's session.
 */
const cheerio = require('cheerio')
const { inspect, unknownElements, decode } = require('./plan-copy')
const { collectScripts } = require('./scripts')

const MB = 1024 * 1024
const mb = (bytes) => `${Math.round((bytes / MB) * 10) / 10} MB`

function sizeWarning (totalBytes, limitBytes) {
  return `This form and its media are ${mb(totalBytes)}. This server copies at most ${mb(limitBytes)} per form. ` +
    'A site administrator can raise the limit with T_FORM_SHARING_MAX_COPY_BYTES.'
}

const attr = (el, name) => (el.attribs[name] === undefined ? null : el.attribs[name])
const flag = (el, name) => el.attribs[name] !== undefined

// The parser keeps <template> content under its own root node, so `.find()` and `.closest()` from a
// form item stop at the template; walk the parents by hand instead.
function sectionOf (el) {
  for (let p = el.parent; p; p = p.parent) if (p.name === 'tangy-form-item') return p
  return null
}

function questions ($) {
  const sections = $('tangy-form-item').toArray().map(item => ({ id: attr(item, 'id'), title: attr(item, 'title') }))
  const inputs = []
  $('[name]').each((_, el) => {
    const item = sectionOf(el)
    if (!item || el.name === 'option') return
    inputs.push({
      sectionId: attr(item, 'id'),
      element: el.name,
      name: attr(el, 'name'),
      label: attr(el, 'label'),
      hintText: attr(el, 'hint-text'),
      type: attr(el, 'type'),
      required: flag(el, 'required'),
      disabled: flag(el, 'disabled'),
      hidden: flag(el, 'hidden'),
      options: $(el).children('option').toArray().map(o => ({ value: attr(o, 'value'), label: $(o).text().trim() }))
    })
  })
  return { sections, inputs }
}

function buildPrintout ({ release, signed, catalogue = {}, formHtml, registeredElements, maxCopyBytes }) {
  const totalBytes = release.files.reduce((n, f) => n + f.size, 0)
  const overLimit = totalBytes > maxCopyBytes
  const out = {
    metadata: {
      shareId: release.shareId,
      title: typeof catalogue.title === 'string' && catalogue.title ? catalogue.title : release.form.id,
      description: catalogue.description,
      version: release.version,
      publishedAt: release.publishedAt,
      visibility: release.visibility,
      licence: release.licence,
      signed,
      requires: release.requires,
      files: release.files.map(({ path, contentType, size }) => ({ path, contentType, size }))
    },
    size: { totalBytes, limitBytes: maxCopyBytes, overLimit, warning: overLimit ? sizeWarning(totalBytes, maxCopyBytes) : null },
    sections: [],
    inputs: [],
    scripts: [],
    reviewCount: 0,
    unknownElements: [],
    checks: { copyable: true }
  }

  let source
  try {
    source = decode(formHtml)
    inspect(source)
  } catch (e) {
    out.checks = { copyable: false, code: e.code, message: e.message }
  }
  if (out.checks.copyable && overLimit) out.checks = { copyable: false, code: 'TOO_LARGE', message: out.size.warning }
  if (source === undefined) return out

  // A refused form is still printed, from a lenient parse, so the reviewer sees what was refused.
  const $ = cheerio.load(source, null, false)
  Object.assign(out, questions($))
  out.scripts = collectScripts($)
  out.reviewCount = out.scripts.filter(s => s.level === 'review').length
  out.unknownElements = unknownElements($, registeredElements)
  return out
}

module.exports = { buildPrintout, sizeWarning }
