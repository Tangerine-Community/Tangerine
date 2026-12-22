const { buildPrintout, sizeWarning } = require('./printout')

const FORM = `<tangy-form id="egra" title="EGRA" on-submit="goToEnd()">
  <tangy-form-item id="s1" title="Consent" on-open="window.x = 1">
    <tangy-radio-buttons name="consent" label="Do you agree?" required>
      <option value="1">Yes</option>
      <option value="0">No</option>
    </tangy-radio-buttons>
    <tangy-input name="age" label="Age" type="number" hint-text="In years" valid-if="getValue('age') > 3" disabled hidden></tangy-input>
  </tangy-form-item>
</tangy-form>`

const release = {
  shareId: 'egra-kenya', version: '3', publishedAt: '2026-11-03T10:00:00Z', visibility: 'public', licence: 'CC-BY-4.0',
  form: { id: 'egra' },
  files: [
    { path: 'form.html', contentType: 'text/html', size: 400, sha256: 'a'.repeat(64) },
    { path: 'media/cat.png', contentType: 'image/png', size: 2 * 1024 * 1024, sha256: 'b'.repeat(64) }
  ],
  requires: { elements: ['tangy-form'], locationLevels: ['region'] }
}
const ALL = { has: () => true }
const catalogue = { title: 'EGRA', description: 'Early grade reading' }
const build = (overrides = {}) => buildPrintout({ release, catalogue, signed: true, formHtml: Buffer.from(FORM), registeredElements: ALL, maxCopyBytes: 200 * 1024 * 1024, ...overrides })

describe('buildPrintout', () => {
  it('reports the metadata and file list without urls', () => {
    const out = build()
    expect(out.metadata).toEqual({
      shareId: 'egra-kenya', title: 'EGRA', description: 'Early grade reading', version: '3', publishedAt: '2026-11-03T10:00:00Z',
      visibility: 'public', licence: 'CC-BY-4.0', signed: true, requires: { elements: ['tangy-form'], locationLevels: ['region'] },
      files: [{ path: 'form.html', contentType: 'text/html', size: 400 }, { path: 'media/cat.png', contentType: 'image/png', size: 2 * 1024 * 1024 }]
    })
  })

  it('lists sections and their questions like the form print-out', () => {
    const out = build()
    expect(out.sections).toEqual([{ id: 's1', title: 'Consent' }])
    expect(out.inputs).toEqual([
      { sectionId: 's1', element: 'tangy-radio-buttons', name: 'consent', label: 'Do you agree?', hintText: null, type: null, required: true, disabled: false, hidden: false, options: [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }] },
      { sectionId: 's1', element: 'tangy-input', name: 'age', label: 'Age', hintText: 'In years', type: 'number', required: false, disabled: true, hidden: true, options: [] }
    ])
  })

  // A real tangy-form keeps each page's inputs inside <template>, which the parser holds in a separate
  // root node: a search from the form item does not reach them. Found on the rig, 2026-11-04.
  it('lists the questions inside a page <template>, as real forms write them', () => {
    const templated = FORM.replace('on-open="window.x = 1">', 'on-open="window.x = 1"><template>').replace('</tangy-form-item>', '</template></tangy-form-item>')
    expect(templated).toContain('<template>')
    const out = build({ formHtml: Buffer.from(templated) })
    expect(out.inputs).toEqual(build().inputs)
  })

  it('lists every script with its review level', () => {
    expect(build().scripts.map(s => [s.id, s.attribute, s.level])).toEqual([
      ['egra', 'on-submit', 'simple'],
      ['s1', 'on-open', 'review'],
      ['age', 'valid-if', 'simple']
    ])
    expect(build().reviewCount).toBe(1)
  })

  it('says the form can be copied when the checks pass', () => {
    expect(build().checks).toEqual({ copyable: true })
  })

  it('still prints a form the checks refuse, and says why', () => {
    const out = build({ formHtml: Buffer.from(FORM.replace('</tangy-form>', '<!-- x --></tangy-form>')) })
    expect(out.checks).toEqual({ copyable: false, code: 'FORM_REFUSED', message: expect.stringContaining('<!') })
    expect(out.inputs.length).toBe(2)
  })

  it('names the elements this server does not define, and still allows the copy', () => {
    const out = build({ registeredElements: { has: (n) => n !== 'tangy-radio-buttons' } })
    expect(out.checks).toEqual({ copyable: true })
    expect(out.unknownElements).toEqual(['tangy-radio-buttons'])
    expect(build().unknownElements).toEqual([])
  })

  it('warns, in plain words, when the release is over the copy limit', () => {
    const out = build({ maxCopyBytes: 1024 * 1024 })
    expect(out.size).toEqual({ totalBytes: 400 + 2 * 1024 * 1024, limitBytes: 1024 * 1024, overLimit: true, warning: sizeWarning(400 + 2 * 1024 * 1024, 1024 * 1024) })
    expect(out.checks.copyable).toBe(false)
    expect(build().size).toMatchObject({ overLimit: false, warning: null })
  })
})

describe('sizeWarning', () => {
  it('gives sizes in MB and says how to raise the limit', () => {
    expect(sizeWarning(327614054, 209715200)).toBe(
      'This form and its media are 312.4 MB. This server copies at most 200 MB per form. ' +
      'A site administrator can raise the limit with T_FORM_SHARING_MAX_COPY_BYTES.')
  })
})
