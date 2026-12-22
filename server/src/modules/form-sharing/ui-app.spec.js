/**
 * `ui/app.js`, the form-sharing editor screen: every renderer must escape shared-form text (it comes from another server).
 * Same harness as integration/ui-app.spec.js: a `vm` context with stubbed browser globals, no jsdom.
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SOURCE = fs.readFileSync(path.join(__dirname, 'ui', 'app.js'), 'utf8')
const HELPERS = fs.readFileSync(path.join(__dirname, '..', '..', 'util', 'module-ui-helpers.js'), 'utf8')
function load () {
  // The page loads the shared helpers first (index.html), as the browser does: no module system there.
  const sandbox = { customElements: { define () {} }, HTMLElement: class {} }
  vm.runInNewContext(HELPERS, sandbox)
  sandbox.module = { exports: {} }
  vm.runInNewContext(SOURCE, sandbox)
  return sandbox.module.exports
}
const ui = load()

const EVIL = '<img src=x onerror="alert(1)">'
const noRawTag = (html) => expect(html).not.toMatch(/<img|onerror="/)

const PRINTOUT = {
  metadata: {
    shareId: 'egra-kenya', title: `EGRA ${EVIL}`, description: EVIL, version: '3', publishedAt: '2026-11-03T10:00:00Z',
    visibility: 'public', licence: 'CC-BY-4.0', signed: true, requires: { elements: ['tangy-form'], locationLevels: ['region'] },
    files: [{ path: 'form.html', contentType: 'text/html', size: 400 }, { path: 'media/cat.png', contentType: 'image/png', size: 2048 }]
  },
  size: { totalBytes: 2448, limitBytes: 209715200, overLimit: false, warning: null },
  sections: [{ id: 's1', title: EVIL }],
  inputs: [{ sectionId: 's1', element: 'tangy-radio-buttons', name: 'consent', label: EVIL, hintText: null, type: null, required: true, disabled: false, hidden: false, options: [{ value: '1', label: EVIL }] }],
  scripts: [
    { element: 'tangy-form-item', id: 's1', attribute: 'on-change', code: "inputEnable('q2')", level: 'simple', reasons: [] },
    { element: 'tangy-input', id: 'q1', attribute: 'valid-if', code: `</pre>${EVIL}`, level: 'review', reasons: ['uses `window`'] }
  ],
  reviewCount: 1,
  checks: { copyable: true }
}

describe('escape', () => {
  it('escapes every character that can open a tag or close an attribute', () => {
    expect(ui.escape(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
    expect(ui.escape(undefined)).toBe('')
    expect(ui.escape(null)).toBe('')
  })
})

describe('renderConnections', () => {
  it('shows the library connection, escaped, with no secret field to show', () => {
    const html = ui.renderConnections([{ id: 'c1', label: EVIL, baseUrl: 'https://library.test', scope: 'group', hasSecret: true, createdBy: 'admin', createdAt: '2026-11-03T12:00:00Z' }], { manage: true })
    noRawTag(html)
    expect(html).toContain('data-connection="c1"')
    expect(html).toContain('https://library.test')
    expect(html).toContain('key stored')
  })

  it('offers a manager Browse, Replace key and Remove on each key, and Add another key below', () => {
    const rows = [
      { id: 'c1', label: 'Central', baseUrl: 'https://x.test', scope: 'group', hasSecret: true },
      { id: 'c2', label: 'Partner', baseUrl: 'https://x.test', scope: 'group', hasSecret: true }
    ]
    const html = ui.renderConnections(rows, { manage: true })
    for (const id of ['c1', 'c2']) {
      expect(html).toContain(`data-connection="${id}"`)
      expect(html).toMatch(new RegExp(`data-rekey="${id}"[^>]*>Replace key<`))
      expect(html).toMatch(new RegExp(`data-remove="${id}"[^>]*>Remove<`))
    }
    expect(html).toMatch(/data-add-key[^>]*>Add another key</)
  })

  it('offers a viewer Browse only', () => {
    const html = ui.renderConnections([{ id: 'c1', label: 'L', baseUrl: 'https://x.test', scope: 'group', hasSecret: true }], { view: true })
    expect(html).toContain('data-connection="c1"')
    expect(html).not.toMatch(/data-rekey=|data-remove=|data-add-key/)
  })

  it('asks a manager for a key when the group has none yet, and tells anyone else who enters it', () => {
    expect(ui.renderConnections([], { manage: true })).toMatch(/data-add-key[^>]*>Add key</)
    const viewer = ui.renderConnections([], { view: true })
    expect(viewer).not.toMatch(/data-rekey=|data-add-key/)
    expect(viewer).toMatch(/manager of this group/)
  })

  // Owner, 2026-11-12: link to the library and its free sign-up, from the configured address only.
  it('links to the library and its free sign-up, in a new tab', () => {
    for (const rows of [[], [{ id: 'c1', label: 'L', baseUrl: 'https://library.test', scope: 'group', hasSecret: true }]]) {
      const html = ui.renderConnections(rows, { view: true, libraryUrl: 'https://library.test' })
      expect(html).toMatch(/<a href="https:\/\/library\.test\/sign-up" target="_blank" rel="noopener noreferrer">[^<]*free[^<]*<\/a>/i)
      expect(html).toMatch(/<a href="https:\/\/library\.test\/" target="_blank" rel="noopener noreferrer">/)
    }
    for (const libraryUrl of [undefined, null, 'http://library.test', 'javascript:alert(1)', 'https://a.test" onclick="x']) {
      expect(ui.renderConnections([], { view: true, libraryUrl })).not.toContain('sign-up')
    }
  })

  it('says a connection with no key needs one', () => {
    expect(ui.renderConnections([{ id: 'c1', label: 'L', baseUrl: 'https://x.test', scope: 'group', hasSecret: false }])).toContain('No key yet - enter the key from your library account')
  })

  it('offers Replace key on a connection with a key, and Enter key on one without, to a manager only', () => {
    const rows = [
      { id: 'c1', label: 'L', baseUrl: 'https://x.test', scope: 'group', hasSecret: true },
      { id: 'c2', label: 'L', baseUrl: 'https://x.test', scope: 'group', hasSecret: false }
    ]
    const html = ui.renderConnections(rows, { manage: true })
    expect(html).toMatch(/data-rekey="c1"[^>]*>Replace key</)
    expect(html).toMatch(/data-rekey="c2"[^>]*>Enter key</)
    expect(ui.renderConnections(rows, { view: true })).not.toContain('data-rekey=')
  })

  it('never puts an unsafe connection id into a button', () => {
    const html = ui.renderConnections([{ id: '"><img src=x>', label: 'L', baseUrl: 'https://x.test', hasSecret: true }], { manage: true })
    expect(html).not.toMatch(/data-connection=|data-rekey=|data-remove=|<img/)
  })

  it('shows when the key expires, and flags a key past its date', () => {
    const row = { id: 'c1', label: 'L', baseUrl: 'https://x.test', scope: 'group', hasSecret: true, keyExpiresAt: '2027-02-01T00:00:00Z' }
    const before = ui.renderConnections([row], {}, Date.parse('2027-01-01T00:00:00Z'))
    expect(before).toContain('expires 2027-02-01')
    expect(before).not.toContain('class="flag"')
    expect(ui.renderConnections([row], {}, Date.parse('2027-02-02T00:00:00Z'))).toMatch(/class="flag">expired 2027-02-01/)
    expect(ui.renderConnections([{ ...row, keyExpiresAt: `${EVIL}` }], {})).not.toMatch(/<img/)
  })
})

describe('renderKeyForm', () => {
  it('asks for the key in a password field, naming the connection, escaped', () => {
    const html = ui.renderKeyForm({ id: 'c1', label: EVIL })
    noRawTag(html)
    expect(html).toContain('data-form="key"')
    expect(html).toMatch(/<input name="secret" type="password" autocomplete="new-password" required/)
    expect(html).toContain('data-cancel-key')
  })

  it('names the connection whose key it replaces', () => {
    expect(ui.renderKeyForm({ id: 'c1', label: 'Partner' })).toMatch(/data-connection-id="c1"/)
  })

  it('asks for a label and a key when adding a key', () => {
    const html = ui.renderKeyForm(undefined)
    expect(html).toContain('data-form="add-key"')
    expect(html).toMatch(/<input name="label"[^>]*maxlength="60"[^>]*required/)
    expect(html).toMatch(/<input name="secret" type="password" autocomplete="new-password" required/)
    expect(html).toMatch(/library account/)
  })
})

describe('adding and removing keys', () => {
  it('posts a new key, puts a replaced key on its own connection, and deletes a removed one', () => {
    expect(SOURCE).toMatch(/'POST', '\/connections'/)
    expect(SOURCE).toMatch(/'PUT', `\/connections\/\$\{[^}]+\}\/key`/)
    expect(SOURCE).toMatch(/'DELETE', `\/connections\/\$\{[^}]+\}`/)
    expect(SOURCE).not.toMatch(/'PUT', '\/key'/)
  })
})

describe('renderForms', () => {
  it('marks a form New version only when the library is ahead of the copy in this group', () => {
    const html = (version, copiedVersion) => ui.renderForms({ forms: [{ shareId: 'a', title: 't', version, copiedVersion, metadata: {} }], nextCursor: null }, { copy: true })
    expect(html('10', 9)).toMatch(/New version<\/span>[\s\S]*This group has version 9/)
    expect(html('10', 9)).toContain('data-copy="a"')
    for (const same of [html('3', 3), html('3', 4), html('3', undefined)]) expect(same).not.toContain('New version')
  })

  it('shows each form with its metadata and Preview / Copy buttons, escaped', () => {
    const html = ui.renderForms({
      forms: [{ shareId: 'egra-kenya', title: EVIL, description: EVIL, version: '3', updatedAt: '2026-11-01T00:00:00Z', visibility: 'public', licence: 'CC-BY-4.0', metadata: { country: ['KE'], year: 2026, language: ['en', 'sw'], tags: [EVIL] }, bundle: { size: 3 * 1024 * 1024 } }],
      nextCursor: 'abc'
    }, { copy: true })
    noRawTag(html)
    expect(html).toContain('data-preview="egra-kenya"')
    expect(html).toContain('data-copy="egra-kenya"')
    expect(html).toContain('KE')
    expect(html).toContain('2026')
    expect(html).toContain('en, sw')
    expect(html).toContain('3 MB')
    expect(html).toContain('data-cursor="abc"')
  })

  // Owner, 2026-11-24 (second pass): search results read as a table, like the Improved devices list -
  // grey column labels, one row per form, tags as chips. Cards did not scan well for search results.
  it('lists search results as a table, one row per form, tags as chips', () => {
    const html = ui.renderForms({
      forms: [
        { shareId: 'egra-kenya', title: 'EGRA Kenya', description: 'Early grade reading', version: '3', metadata: { country: ['KE'], year: 2026, language: ['en'], tags: ['reading', 'grade 2'] }, bundle: { size: 1024 * 1024 } },
        { shareId: 'egma-kenya', title: 'EGMA Kenya', version: '1', metadata: {} }
      ],
      nextCursor: null
    }, { copy: true })
    expect(html).not.toContain('form-card')
    expect(html).toMatch(/<table class="fs-table">/)
    expect(html.match(/<tr class="fs-row">/g)).toHaveLength(2)
    expect(html).toMatch(/<div class="fs-title">EGRA Kenya<\/div>\s*<div class="fs-sub">Early grade reading<\/div>/)
    expect(html).toContain('<span class="chip">reading</span><span class="chip">grade 2</span>')
    expect(html).toMatch(/<td class="fs-actions">[\s\S]*data-preview="egra-kenya"[\s\S]*data-copy="egra-kenya"/)
  })

  it('a chip escapes its tag', () => {
    const html = ui.renderForms({ forms: [{ shareId: 'a', title: 't', version: '1', metadata: { tags: [EVIL] } }], nextCursor: null }, {})
    noRawTag(html)
  })

  const withPdfs = (pdfs) => ui.renderForms({ forms: [{ shareId: 'egra-kenya', title: 't', version: '1', metadata: {}, pdfs }], nextCursor: null }, { view: true })

  it('hides Copy from someone who cannot copy, keeping Preview', () => {
    const html = ui.renderForms({ forms: [{ shareId: 'egra-kenya', title: 't', version: '1', metadata: {} }], nextCursor: null }, { view: true })
    expect(html).toContain('data-preview="egra-kenya"')
    expect(html).not.toContain('data-copy=')
  })

  // Owner, 2026-11-12: View PDF parked; a form with PDFs links to its entry on the library site instead,
  // which serves the site at / and the API at /api/* on the same address.
  const LIB = 'https://library.test'
  const withPdfsAt = (pdfs, base) => ui.renderForms({ forms: [{ shareId: 'egra-kenya', title: 't', version: '1', metadata: {}, pdfs }], nextCursor: null }, { view: true }, base)

  it('a form with pdfs links to its library entry in a new tab', () => {
    for (const pdfs of [[{ id: 'guide-1', title: 'Guide', kind: 'report', size: 10 }], [{ id: 'a-1' }, { id: 'b-2' }]]) {
      const html = withPdfsAt(pdfs, LIB)
      expect(html).toMatch(/<a [^>]*href="https:\/\/library\.test\/instruments\/egra-kenya" target="_blank" rel="noopener noreferrer"[^>]*>View PDF in library<\/a>/)
      expect(html).not.toContain('data-pdf')
    }
    expect(withPdfsAt([{ id: 'a-1' }], `${LIB}/`)).toContain('href="https://library.test/instruments/egra-kenya"')
  })

  it('no pdfs, or no safe https library address, shows no link', () => {
    for (const pdfs of [[], undefined]) expect(withPdfsAt(pdfs, LIB)).not.toContain('View PDF')
    for (const base of [undefined, '', 'http://library.test', 'javascript:alert(1)', 'https://library.test/x', 'https://a.test" onclick="x']) {
      expect(withPdfsAt([{ id: 'a-1' }], base)).not.toContain('View PDF')
    }
  })

  it('the click handler no longer fetches a pdf link', () => {
    expect(SOURCE).not.toContain('/pdfs/')
  })

  it('no View as PDF text anywhere', () => {
    expect(SOURCE).not.toContain('View as PDF')
  })

  // The library sends the licence as { id, url, attribution }; a plain string still shows as itself.
  it('shows the licence id, never [object Object], escaped', () => {
    const row = (licence) => ui.renderForms({ forms: [{ shareId: 'egra-kenya', title: 't', version: '1', metadata: {}, licence }], nextCursor: null }, {})
    const html = row({ id: 'CC-BY-4.0', attribution: 'Org A', url: 'https://creativecommons.org/licenses/by/4.0/' })
    expect(html).toContain('CC-BY-4.0')
    expect(html).not.toContain('[object Object]')
    expect(row('CC0-1.0')).toContain('CC0-1.0')
    noRawTag(row({ id: EVIL }))
  })

  it('refuses to put an unsafe share id into an attribute', () => {
    const html = ui.renderForms({ forms: [{ shareId: '"><script>x</script>', title: 't', version: '1', metadata: {} }], nextCursor: null }, { copy: true })
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('data-copy=')
  })
})

describe('renderPrintout', () => {
  it('prints metadata, questions and scripts without rendering any of them', () => {
    const html = ui.renderPrintout(PRINTOUT)
    noRawTag(html)
    expect(html).not.toContain('</pre><')
    expect(html).toContain('CC-BY-4.0')
    expect(html).toContain('Form files signed by the library')
    expect(html).toContain('consent')
    expect(html).toContain('media/cat.png')
  })

  it('marks scripts for review and leaves helper-only scripts plain', () => {
    const html = ui.renderPrintout(PRINTOUT)
    expect(html).toContain('1 script needs review')
    expect(html).toMatch(/class="script review"[\s\S]*uses `window`/)
    expect(html).toMatch(/class="script simple"[\s\S]*helper calls and value checks only/)
  })

  it('offers Copy only to someone who can copy', () => {
    expect(ui.renderPrintout(PRINTOUT, { copy: true })).toContain('data-copy="egra-kenya"')
    expect(ui.renderPrintout(PRINTOUT, { view: true })).not.toContain('data-copy=')
  })

  it('shows why a form cannot be copied and disables Copy', () => {
    const html = ui.renderPrintout({ ...PRINTOUT, checks: { copyable: false, code: 'FORM_REFUSED', message: `form.html refused: ${EVIL}` } }, { copy: true })
    noRawTag(html)
    expect(html).toContain('Cannot be copied')
    expect(html).not.toContain('data-copy=')
  })

  it('lists elements this server does not define as a review note, not a refusal', () => {
    const html = ui.renderPrintout({ ...PRINTOUT, unknownElements: ['acme-widget', EVIL] }, { copy: true })
    noRawTag(html)
    expect(html).toMatch(/class="review-note"[^>]*>[\s\S]*acme-widget/)
    expect(html).not.toContain('Cannot be copied')
    expect(html).toContain('data-copy="egra-kenya"')
    expect(ui.renderPrintout(PRINTOUT)).not.toContain('review-note')
  })

  it('shows the size warning when the form is over the limit', () => {
    const warning = 'This form and its media are 312.4 MB. This server copies at most 200 MB per form.'
    const html = ui.renderPrintout({ ...PRINTOUT, size: { ...PRINTOUT.size, overLimit: true, warning }, checks: { copyable: false, code: 'TOO_LARGE', message: warning } }, { copy: true })
    expect(html).toContain('312.4 MB')
    expect(html).not.toContain('data-copy=')
  })

  it('shows a licence object as its id', () => {
    const html = ui.renderPrintout({ ...PRINTOUT, metadata: { ...PRINTOUT.metadata, licence: { id: 'CC-BY-4.0', attribution: EVIL } } })
    expect(html).toMatch(/Licence<\/th><td>CC-BY-4\.0 \(public\)/)
    expect(html).not.toContain('[object Object]')
    noRawTag(html)
  })

  it('says plainly when a release was not signed', () => {
    expect(ui.renderPrintout({ ...PRINTOUT, metadata: { ...PRINTOUT.metadata, signed: false } })).toContain('Not signed')
  })
})

describe('renderCopyResult', () => {
  it('says the copy is unlisted and lists what to review before listing it', () => {
    const html = ui.renderCopyResult({ formId: 'egra-a1b2c3', signed: true, scripts: PRINTOUT.scripts, unknownElements: ['acme-widget'], entry: { title: EVIL } })
    noRawTag(html)
    expect(html).toContain('egra-a1b2c3')
    expect(html).toContain('unlisted')
    expect(html).toContain('1 script needs review')
    expect(html).toContain('acme-widget')
  })
})

describe('formsQuery', () => {
  it('builds a query from the filled filters only, repeating tags', () => {
    expect(ui.formsQuery({ country: 'KE', year: '', tag: 'reading, math ', q: 'egra', cursor: 'c1' })).toBe('country=KE&tag=reading&tag=math&q=egra&cursor=c1')
  })
})

describe('errorText', () => {
  it('uses the API error message, falling back to the status', () => {
    expect(ui.errorText(403, 'Access Denied at /x')).toBe('You do not have permission to do this.')
    expect(ui.errorText(413, JSON.stringify({ ok: false, code: 'TOO_LARGE', message: 'This form and its media are 312.4 MB.' }))).toBe('This form and its media are 312.4 MB.')
    expect(ui.errorText(500, 'not json')).toBe('Request failed (500).')
  })

  it('shows the library\'s "you need a key" message instead of the generic 403', () => {
    const body = JSON.stringify({ ok: false, code: 'KEY_REQUIRED', message: 'This library needs a key to preview and copy its forms.' })
    expect(ui.errorText(403, body)).toBe('This library needs a key to preview and copy its forms.')
    expect(ui.errorText(403, JSON.stringify({ ok: false, code: 'FORBIDDEN', message: 'x' }))).toBe('You do not have permission to do this.')
  })
})


// Owner, 2026-11-13: one copy of the shared helpers for every module screen.
describe('shared helpers', () => {
  it('index.html loads the shared helpers before app.js', () => {
    const html = fs.readFileSync(path.join(__dirname, 'ui', 'index.html'), 'utf8')
    const shared = html.indexOf('<script src="/editor-modules/shared/ui-helpers.js"></script>')
    expect(shared).toBeGreaterThan(-1)
    expect(shared).toBeLessThan(html.indexOf('<script src="app.js"></script>'))
  })

  it('app.js keeps no copy of escape or the group-id pattern', () => {
    expect(SOURCE).not.toMatch(/const escape = \(/)
    expect(SOURCE).not.toMatch(/editor-modules\|groups/)
    expect(SOURCE).toMatch(/globalThis\.TangerineModuleUi/)
  })
})

// Owner, 2026-11-24: the Library part looks like the rest of the editor - the address and access in the
// same table style as the devices list, and the sign-up line as a note, not loose text.
describe('renderConnections layout', () => {
  const now = Date.parse('2026-11-24T00:00:00Z')
  const c = { id: 'c1', label: 'Library', baseUrl: 'https://library.test', hasSecret: true, keyExpiresAt: '2026-12-12T00:00:00Z' }

  it('shows the connection in the shared table style with Browse in the actions cell', () => {
    const html = ui.renderConnections([c], { manage: true, libraryUrl: 'https://library.test' }, now)
    expect(html).toMatch(/<table class="fs-table">/)
    expect(html).toMatch(/<td class="fs-actions">[\s\S]*data-connection="c1"/)
  })

  it('puts the library and sign-up links in a note box', () => {
    const html = ui.renderConnections([c], { manage: true, libraryUrl: 'https://library.test' }, now)
    expect(html).toMatch(/<div class="fs-note">[\s\S]*href="https:\/\/library\.test\/sign-up"[\s\S]*<\/div>/)
  })
})

// Owner, 2026-11-24: the preview opens in a pop-up (a native <dialog>) instead of below the results,
// so the admin does not scroll away from the list. Copy sits in the pop-up's footer; the copy result
// and any error show in the same pop-up.
describe('preview dialog', () => {
  it('renderDialog puts the escaped title in a header bar with a close button, the body, and a footer', () => {
    const html = ui.renderDialog(EVIL, '<p>body</p>', '<button class="btn">x</button>')
    noRawTag(html)
    expect(html).toMatch(/<header class="fs-dialog-header">[\s\S]*data-close-dialog[\s\S]*<\/header>/)
    expect(html).toMatch(/<div class="fs-dialog-body"><p>body<\/p><\/div>/)
    expect(html).toMatch(/<footer class="fs-dialog-footer">[\s\S]*data-close-dialog[\s\S]*<button class="btn">x<\/button>[\s\S]*<\/footer>/)
  })

  it('renderPreviewDialog shows the print-out with Copy here in the footer, once, for someone who can copy', () => {
    const html = ui.renderPreviewDialog(PRINTOUT, { copy: true })
    noRawTag(html)
    expect(html).toContain('media/cat.png')
    expect(html.match(/data-copy=/g)).toHaveLength(1)
    expect(html).toMatch(/<footer class="fs-dialog-footer">[\s\S]*data-copy="egra-kenya"[\s\S]*Copy here/)
  })

  it('renderPreviewDialog offers no Copy to a viewer or for a form that cannot be copied', () => {
    expect(ui.renderPreviewDialog(PRINTOUT, { view: true })).not.toContain('data-copy=')
    const refused = { ...PRINTOUT, checks: { copyable: false, code: 'TOO_LARGE', message: 'too big' } }
    const html = ui.renderPreviewDialog(refused, { copy: true })
    expect(html).not.toContain('data-copy=')
    expect(html).toContain('Cannot be copied')
  })

  it('renderPreviewDialog names the key the form came from, escaped', () => {
    const html = ui.renderPreviewDialog(PRINTOUT, { view: true }, `Partner ${EVIL}`)
    noRawTag(html)
    expect(html).toMatch(/From: Partner &lt;img/)
    expect(ui.renderPreviewDialog(PRINTOUT, { view: true })).not.toContain('From:')
  })

  it('the results card names the key being browsed', () => {
    expect(SOURCE).toMatch(/textContent = c \? `From: \$\{c\.label\}`/)
  })

  it('renderCopyDialog shows the copy result in the dialog with only Close', () => {
    const html = ui.renderCopyDialog({ formId: 'egra-a1b2c3', signed: true, scripts: PRINTOUT.scripts, entry: { title: EVIL } })
    noRawTag(html)
    expect(html).toContain('egra-a1b2c3')
    expect(html).toContain('unlisted')
    expect(html).not.toContain('data-copy=')
  })

  it('the screen has a <dialog> and opens it with showModal; results no longer render below the list', () => {
    expect(SOURCE).toMatch(/<dialog class="fs-dialog"/)
    expect(SOURCE).toMatch(/\.showModal\(\)/)
    expect(SOURCE).not.toMatch(/data-slot="detail"/)
  })

  it('index.html styles the dialog: backdrop, scrolling body, full screen on a narrow window', () => {
    const html = fs.readFileSync(path.join(__dirname, 'ui', 'index.html'), 'utf8')
    expect(html).toMatch(/\.fs-dialog::backdrop/)
    expect(html).toMatch(/\.fs-dialog-body \{[^}]*overflow-y: auto/)
    expect(html).toMatch(/@media \(max-width: 600px\)[\s\S]*\.fs-dialog/)
  })

  it('a copy reloads the page of the list being shown, so New version goes away', async () => {
    let Screen
    const sandbox = { customElements: { define (name, c) { Screen = c } }, HTMLElement: class {}, confirm: () => true }
    vm.runInNewContext(HELPERS, sandbox)
    vm.runInNewContext(SOURCE, sandbox)
    const calls = []
    const screen = Object.assign(new Screen(), {
      connectionId: 'c1', cursor: 'page2', dialog: {},
      popup: async (title, wait, fn) => { await fn() },
      api: async (method, path) => { calls.push(path); return { formId: 'f', signed: true, scripts: [] } },
      loadForms: async (cursor) => { calls.push(`list ${cursor}`) }
    })
    await screen.onClick({ target: { closest: () => ({ dataset: { copy: 'egra-kenya' } }) } })
    expect(calls).toEqual(['/copy', 'list page2'])
  })
})
