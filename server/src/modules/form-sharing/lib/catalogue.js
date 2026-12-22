// The catalogue (GET /forms/:id) is not signed, so only plain values are taken from it. searchSettings
// is rebuilt from an allow-list: the client evaluates primaryTemplate and secondaryTemplate, so they
// are never copied.
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

const cheerio = require('cheerio')

// A library is another site: its catalogue is untrusted, and its title and description reach
// forms.json, the editor and tablets, some of which render them as HTML. Reduce them here, once.
// The title keeps exactly what shared/html/clean-title-html.js keeps (<t-lang> with its language
// flags, and simple inline formatting, no other attribute); every other element becomes its text.
// A cheerio port of that file's copyAllowed: its DOM version needs happy-dom, which jest cannot load.
const KEPT_TAGS = new Set(['t-lang', 'b', 'i', 'em', 'strong', 'span', 'br', 'sub', 'sup', 'small'])
const escapeText = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
function copyAllowed (nodes) {
  return (nodes || []).map(n => {
    if (n.type === 'text') return escapeText(n.data)
    if (n.type !== 'tag') return ''
    if (!KEPT_TAGS.has(n.name)) return copyAllowed(n.children)
    const flags = n.name === 't-lang'
      ? Object.keys(n.attribs || {}).filter(a => /^[a-z][a-z0-9_-]*$/i.test(a) && !/^on/i.test(a)).map(f => ' ' + f).join('')
      : ''
    if (n.name === 'br') return '<br>'
    return `<${n.name}${flags}>${copyAllowed(n.children)}</${n.name}>`
  }).join('')
}
const fragment = (html) => cheerio.load(`<div>${html}</div>`, null, false)('div').first()
const asText = (html) => fragment(html).text()
const titleAsText = (html) => copyAllowed(fragment(html).get(0).children)

function sanitiseCatalogue (c) {
  const src = c && typeof c === 'object' ? c : {}
  const out = {}
  if (typeof src.title === 'string' && src.title.trim() && src.title.trim().length <= 200) out.title = titleAsText(src.title.trim())
  if (typeof src.description === 'string' && src.description.length <= 2000) out.description = escapeText(asText(src.description))
  const s = src.searchSettings
  if (s && typeof s === 'object' && !Array.isArray(s)) {
    const searchSettings = {}
    if (typeof s.shouldIndex === 'boolean') searchSettings.shouldIndex = s.shouldIndex
    if (Array.isArray(s.variablesToIndex) && s.variablesToIndex.length <= 100 && s.variablesToIndex.every(v => typeof v === 'string' && VARIABLE.test(v))) {
      searchSettings.variablesToIndex = [...s.variablesToIndex]
    }
    if (Object.keys(searchSettings).length) out.searchSettings = searchSettings
  }
  return out
}

module.exports = { sanitiseCatalogue }
