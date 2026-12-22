const { planCopy } = require('./plan-copy')

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('cat')])

const REGISTERED = new Set(['tangy-form', 'tangy-form-item', 'tangy-input', 'tangy-radio-buttons', 'tangy-radio-button', 'tangy-image'])

const FORM = `<tangy-form id="egra" title="EGRA">
  <tangy-form-item id="item1" on-change="if (getValue('q1') === '1') { inputEnable('q2') }">
    <tangy-image src="./assets/media/cat.png"></tangy-image>
    <tangy-input name="q1" valid-if="input.value.length > 0" hint-text="assets/media/cat.png.bak"></tangy-input>
  </tangy-form-item>
</tangy-form>`

function release (overrides = {}) {
  return {
    shareId: 'egra-kenya',
    version: '3',
    licence: 'CC-BY-4.0',
    form: { id: 'egra' },
    files: [{ path: 'form.html' }, { path: 'media/cat.png', contentType: 'image/png' }],
    ...overrides
  }
}

const CATALOGUE = { title: 'EGRA', description: 'Early grade reading', searchSettings: { shouldIndex: true } }

function plan ({ html = FORM, rel = release(), existingIds = [], registered = REGISTERED, catalogue = CATALOGUE } = {}) {
  return planCopy({
    release: rel,
    catalogue,
    files: { 'form.html': Buffer.from(html), 'media/cat.png': PNG },
    existingIds: new Set(existingIds),
    registeredElements: registered,
    connection: { id: 'conn-1', label: 'Tangerine Central Library' },
    signed: true,
    now: '2026-11-03T12:00:00.000Z',
    suffix: () => 'a1b2c3'
  })
}

const codeOf = (fn) => { try { fn(); return 'NO_ERROR' } catch (e) { return e.code } }

describe('planCopy', () => {
  it('keeps a free form id, lands unlisted, and records where the copy came from', () => {
    const out = plan()
    expect(out.formId).toBe('egra')
    expect(out.entry).toEqual({
      id: 'egra',
      src: './assets/egra/form.html',
      title: 'EGRA',
      description: 'Early grade reading',
      listed: false,
      searchSettings: { shouldIndex: true },
      sharedFrom: { connectionId: 'conn-1', sourceLabel: 'Tangerine Central Library', shareId: 'egra-kenya', version: '3', licence: 'CC-BY-4.0', copiedAt: '2026-11-03T12:00:00.000Z', signed: true }
    })
  })

  it('ignores catalogue fields outside the allow-list', () => {
    expect(plan({ catalogue: { ...CATALOGUE, customSyncSettings: { enabled: true }, listed: true } }).entry.customSyncSettings).toBeUndefined()
  })

  it('falls back to the form id when the catalogue has no title', () => {
    expect(plan({ catalogue: {} }).entry.title).toBe('egra')
  })

  it('falls back to the form id when the catalogue title is not a string', () => {
    expect(plan({ catalogue: { title: 5 } }).entry.title).toBe('egra')
  })

  it('picks a new id on collision and rewrites the root tangy-form id', () => {
    const out = plan({ existingIds: ['egra'] })
    expect(out.formId).toBe('egra-a1b2c3')
    expect(out.entry.src).toBe('./assets/egra-a1b2c3/form.html')
    expect(out.formHtml).toMatch(/^<tangy-form id="egra-a1b2c3" title="EGRA"[ >]/)
    expect(out.formHtml).toContain('<tangy-form-item id="item1"')
  })

  it('adds no form-version on import: only a prod or survey release sets it', () => {
    const out = plan({ rel: release({ publishedAt: '2026-11-03T10:00:05Z' }) })
    expect(out.formHtml).not.toMatch(/form-version/i)
    expect(out.formHtml).toMatch(/^<tangy-form id="egra" title="EGRA">/)
  })

  it('puts media in the flat media folder under a per-form prefix and rewrites only exact references', () => {
    const out = plan()
    expect(out.media).toEqual([{ fileName: 'egra__cat.png', buffer: PNG }])
    expect(out.formHtml).toContain('src="./assets/media/egra__cat.png"')
    expect(out.formHtml).toContain('hint-text="assets/media/cat.png.bak"')
  })

  it('lists every script for the review screen, flagging what is more than helper calls', () => {
    expect(plan().scripts).toEqual([
      { element: 'tangy-form-item', id: 'item1', attribute: 'on-change', code: "if (getValue('q1') === '1') { inputEnable('q2') }", level: 'simple', reasons: [] },
      { element: 'tangy-input', id: 'q1', attribute: 'valid-if', code: 'input.value.length > 0', level: 'simple', reasons: [] }
    ])
  })

  it.each([
    ['an HTML comment', FORM.replace('<tangy-form-item', '<!-- note --><tangy-form-item')],
    ['a doctype or CDATA', `<!DOCTYPE html>${FORM}`],
    ['a processing instruction', `<?xml version="1.0"?>${FORM}`],
    ['a script element', FORM.replace('</tangy-form>', '<SCRIPT>alert(1)</SCRIPT></tangy-form>')],
    ['a native event handler', FORM.replace('<tangy-input name="q1"', '<tangy-input name="q1" onclick="x()"')],
    ['a javascript: url', FORM.replace('./assets/media/cat.png', 'JavaScript:alert(1)')],
    ['an iframe', FORM.replace('</tangy-form-item>', '<iframe src="https://x"></iframe></tangy-form-item>')],
    ['srcdoc', FORM.replace('<tangy-image', '<tangy-image srcdoc="x"')],
    ['two root elements', `${FORM}<div></div>`],
    ['no tangy-form root', '<div><tangy-input name="q"></tangy-input></div>'],
    ['a nested tangy-form', FORM.replace('</tangy-form-item>', '<tangy-form id="x"></tangy-form></tangy-form-item>')]
  ])('refuses form.html with %s', (_, html) => {
    expect(codeOf(() => plan({ html }))).toBe('FORM_REFUSED')
  })

  // A group's custom app or content set can define its own elements, which this list cannot know.
  it('copies a form with elements the destination does not register, naming them for review', () => {
    const out = plan({ html: FORM.replace('</tangy-form-item>', '<tangy-gps name="g"></tangy-gps><acme-widget></acme-widget></tangy-form-item>') })
    expect(out.formId).toBe('egra')
    expect(out.unknownElements).toEqual(['tangy-gps', 'acme-widget'])
    expect(plan().unknownElements).toEqual([])
  })

  // verifyManifest refuses both first; planCopy must not depend on its caller having run it.
  it.each(['../client', '_design', 'a/b', ''])('refuses an unsafe form id %j even without verifyManifest', (id) => {
    const rel = release({ form: { id, title: 'x' } })
    expect(codeOf(() => plan({ rel }))).toBe('FORM_REFUSED')
  })

  it.each(['media/../../app-config.json', 'media/a/b.png', 'media/.hidden', 'other/x.png'])('refuses the media path %s even without verifyManifest', (p) => {
    const rel = release({ files: [{ path: 'form.html' }, { path: p }] })
    expect(codeOf(() => plan({ rel }))).toBe('FORM_REFUSED')
  })

  it('refuses a media file whose bytes are not the type it claims', () => {
    const out = () => planCopy({
      release: release({ files: [{ path: 'form.html' }, { path: 'media/cat.png', contentType: 'image/png' }] }),
      files: { 'form.html': Buffer.from(FORM), 'media/cat.png': Buffer.from('<html><script>alert(1)</script>') },
      existingIds: new Set(), registeredElements: REGISTERED, connection: { id: 'c', label: 'l' }, now: 'n', suffix: () => 'a1b2c3'
    })
    expect(codeOf(out)).toBe('FORM_REFUSED')
  })

  it('refuses a form.html that is not valid UTF-8', () => {
    const out = () => planCopy({
      release: release(),
      files: { 'form.html': Buffer.from([0x3c, 0xff, 0xfe]), 'media/cat.png': PNG },
      existingIds: new Set(),
      registeredElements: REGISTERED,
      connection: { id: 'c', label: 'l' },
      now: 'n',
      suffix: () => 'a1b2c3'
    })
    expect(codeOf(out)).toBe('FORM_REFUSED')
  })
})
