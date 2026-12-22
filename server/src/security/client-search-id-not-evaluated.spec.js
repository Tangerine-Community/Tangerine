/**
 * search.component.ts templateSearchResult must not eval a synced response `_id` as template-literal source (escapeSearchDocForMarkup escapes only & < > " ').
 * The method text is read with fs and compiled via `new Function`; proves the string build and eval only, not Angular/DOM or delivery.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', '..')
const SRC = path.join(ROOT, 'client', 'src', 'app', 'core', 'search', 'search.component.ts')
const { escapeSearchDocForMarkup } = require(path.join(ROOT, 'client', 'src', 'app', 'core', 'search', 'escape-search-doc.ts'))

function loadTemplateSearchResult() {
  const text = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n')
  const m = text.match(/\n  templateSearchResult\(searchDoc\) \{\n([\s\S]*?)\n  \}\n/)
  if (!m) throw new Error('templateSearchResult not found in search.component.ts')
  return new Function('escapeSearchDocForMarkup', `return function (searchDoc) {\n${m[1]}\n}`)(escapeSearchDocForMarkup)
}

const component = {
  formsInfo: [{ id: 'f1', title: 'F', searchSettings: { shouldIndex: true, primaryTemplate: '', secondaryTemplate: '' } }],
  formTypesInfo: [{ id: 'response', iconTemplate: 'x', resumeFormResponseLinkTemplate: '/r/${searchDoc._id}' }]
}

describe('search result primary line with no primaryTemplate', () => {
  const templateSearchResult = loadTemplateSearchResult()
  afterEach(() => { delete globalThis.__pwned })

  it('admit: a normal id renders as text and in the open link', () => {
    const html = templateSearchResult.call(component, { _id: 'abc-123', formId: 'f1', formType: 'response', variables: {} })
    expect(html).toContain('<div> abc-123</div>')
    expect(html).toContain('open-link="/r/abc-123"')
  })

  it('a backtick payload in a synced _id does not execute', () => {
    const _id = 'x`+(globalThis.__pwned=1)+`'
    let html
    try {
      html = templateSearchResult.call(component, { _id, formId: 'f1', formType: 'response', variables: {} })
    } catch (e) { /* a refusal by throwing is acceptable; execution is not */ }
    expect(globalThis.__pwned).toBeUndefined()
    if (html !== undefined) expect(html).toContain('x`+(globalThis.__pwned=1)+`')
  })
})
