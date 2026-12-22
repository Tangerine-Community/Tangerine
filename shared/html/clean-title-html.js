/**
 * Reduce a title to text plus <t-lang> and simple inline formatting; the one copy for the editor and the client.
 * Everything else is reduced to text (titles can come from lower-trust writers); parsed in an inert <template>.
 * `doc` defaults to the page's document; the server jest suite passes a happy-dom one.
 */
const KEPT_TAGS = new Set(['T-LANG', 'B', 'I', 'EM', 'STRONG', 'SPAN', 'BR', 'SUB', 'SUP', 'SMALL'])
const TEXT_NODE = 3
const ELEMENT_NODE = 1

function copyAllowed (doc, from, into) {
  from.childNodes.forEach(child => {
    if (child.nodeType === TEXT_NODE) {
      into.appendChild(doc.createTextNode(child.textContent))
    } else if (child.nodeType === ELEMENT_NODE) {
      if (!KEPT_TAGS.has(child.tagName)) return copyAllowed(doc, child, into)
      const kept = doc.createElement(child.tagName.toLowerCase())
      if (child.tagName === 'T-LANG') {
        Array.from(child.attributes)
          .filter(a => /^[a-z][a-z0-9_-]*$/i.test(a.name) && !/^on/i.test(a.name))
          .forEach(a => kept.setAttribute(a.name, ''))
      }
      copyAllowed(doc, child, kept)
      into.appendChild(kept)
    }
  })
}

function cleanTitleHtml (html, doc) {
  doc = doc || document
  const source = doc.createElement('template')
  source.innerHTML = String(html == null ? '' : html)
  const out = doc.createElement('template')
  copyAllowed(doc, source.content, out.content)
  return out.innerHTML
}

module.exports = { cleanTitleHtml }
