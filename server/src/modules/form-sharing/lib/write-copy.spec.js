const fs = require('fs')
const os = require('os')
const path = require('path')
const { writeCopy } = require('./write-copy')

let root, clientDir
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tng-write-'))
  clientDir = path.join(root, 'group-a', 'client')
  fs.mkdirSync(path.join(clientDir, 'media'), { recursive: true })
  fs.writeFileSync(path.join(clientDir, 'forms.json'), '[]')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const plan = (overrides = {}) => ({
  formId: 'egra',
  formHtml: '<tangy-form id="egra"></tangy-form>',
  media: [{ fileName: 'egra__cat.png', buffer: Buffer.from('png') }],
  entry: { id: 'egra', src: './assets/egra/form.html' },
  ...overrides
})
const codeOf = (fn) => { try { fn(); return 'NO_ERROR' } catch (e) { return e.code } }

describe('writeCopy', () => {
  it('writes media, form.html, then the forms.json entry', () => {
    writeCopy(clientDir, plan())
    expect(fs.readFileSync(path.join(clientDir, 'egra', 'form.html'), 'utf8')).toContain('egra')
    expect(fs.existsSync(path.join(clientDir, 'media', 'egra__cat.png'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(clientDir, 'forms.json'), 'utf8')).map(f => f.id)).toEqual(['egra'])
  })

  it.each([
    ['a form id that climbs out', { formId: '../group-b' }],
    ['a media name that climbs out', { media: [{ fileName: '../../app-config.json', buffer: Buffer.from('x') }] }],
    ['a media name with a separator', { media: [{ fileName: 'sub/x.png', buffer: Buffer.from('x') }] }]
  ])('refuses %s and writes nothing', (_, overrides) => {
    expect(codeOf(() => writeCopy(clientDir, plan(overrides)))).toBe('UNSAFE_PATH')
    expect(fs.readdirSync(path.join(root))).toEqual(['group-a'])
    expect(fs.readdirSync(clientDir).sort()).toEqual(['forms.json', 'media'])
    expect(fs.readdirSync(path.join(clientDir, 'media'))).toEqual([])
    expect(fs.existsSync(path.join(root, 'app-config.json'))).toBe(false)
  })
})
