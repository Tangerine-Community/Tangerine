/**
 * Tablet search results eval the admin-authored primaryTemplate/secondaryTemplate into `innerHTML`, so synced values are escaped
 * with the shared `escapeHtml` (shared/html/escape-html.js) before the templates see them: safe in text nodes and quoted attributes.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', '..')
const { escapeHtml } = require(path.join(ROOT, 'shared', 'html', 'escape-html.js'))
const { escapeSearchDocForMarkup } = require(path.join(ROOT, 'client', 'src', 'app', 'core', 'search', 'escape-search-doc.ts'))

describe('escapeHtml (shared)', () => {
  it('escapes the five markup characters', () => {
    expect(escapeHtml(`<img src=x onerror="a('1')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;1&#39;)&quot;&gt;&amp;')
  })
  it('keeps plain text and renders null/undefined as empty', () => {
    expect(escapeHtml('Amina Juma')).toBe('Amina Juma')
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(undefined)).toBe('')
  })
})

describe('escapeSearchDocForMarkup', () => {
  const doc = {
    _id: 'abc-123', formId: 'registration', formType: 'form', lastModified: 1700000000000,
    variables: {
      first_name: '<img src=x onerror=alert(1)>',
      plain: 'Amina',
      age: 9,
      consent: true,
      none: null,
      gender: [{ name: 'f', value: '"><script>x</script>' }]
    }
  }
  const out = escapeSearchDocForMarkup(doc)

  it('escapes a device-written variable', () => {
    expect(out.variables.first_name).toBe('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('escapes strings nested in arrays and objects (checkbox values)', () => {
    expect(out.variables.gender[0].value).toBe('&quot;&gt;&lt;script&gt;x&lt;/script&gt;')
  })
  it('admits: plain text, numbers, booleans, null and ids are unchanged', () => {
    expect(out.variables.plain).toBe('Amina')
    expect(out.variables.age).toBe(9)
    expect(out.variables.consent).toBe(true)
    expect(out.variables.none).toBe(null)
    expect(out._id).toBe('abc-123')
    expect(out.lastModified).toBe(1700000000000)
  })
  it('does not mutate the search doc', () => {
    expect(doc.variables.first_name).toBe('<img src=x onerror=alert(1)>')
  })
  it('a template evaluated against it yields no markup from the value', () => {
    const searchDoc = out
    const html = eval('`<div open-link="#/x/${searchDoc._id}">${searchDoc.variables.first_name} ${searchDoc.variables.gender[0].value}</div>`')
    expect(html).not.toMatch(/<img|<script|"><|onerror="/)
  })
})

describe('search.component.ts escapes before the templates are evaluated', () => {
  const src = fs.readFileSync(path.join(ROOT, 'client', 'src', 'app', 'core', 'search', 'search.component.ts'), 'utf8')
  it('templateSearchResult rebinds searchDoc to the escaped copy before any eval', () => {
    const body = src.slice(src.indexOf('templateSearchResult(searchDoc'))
    const rebind = body.search(/searchDoc\s*=\s*escapeSearchDocForMarkup\(searchDoc\)/)
    expect(rebind).toBeGreaterThan(-1)
    expect(rebind).toBeLessThan(body.indexOf('eval('))
  })
})

describe('one escapeHtml', () => {
  it('the editor re-exports the shared copy instead of keeping its own', () => {
    const editor = fs.readFileSync(path.join(ROOT, 'editor', 'src', 'app', 'shared', 'html-escape.ts'), 'utf8')
    expect(editor).toMatch(/export\s*\{\s*escapeHtml\s*\}\s*from\s*'\.\.\/\.\.\/\.\.\/\.\.\/shared\/html\/escape-html'/)
    expect(editor).not.toMatch(/ENTITIES/)
  })
})
