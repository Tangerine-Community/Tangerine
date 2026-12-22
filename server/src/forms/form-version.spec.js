const fs = require('fs')
const os = require('os')
const path = require('path')
const { stampFormVersions, versionAt } = require('./form-version')

const FORM = (title = 'One') => `<tangy-form id="f1" title="${title}">\n  <tangy-form-item id="i"></tangy-form-item>\n</tangy-form>`

let groupDir
const client = (...p) => path.join(groupDir, 'client', ...p)
const read = (id) => fs.readFileSync(client(id, 'form.html'), 'utf8')
const version = (id) => (read(id).match(/form-version="([^"]*)"/) || [])[1]
const write = (id, html) => { fs.mkdirSync(client(id), { recursive: true }); fs.writeFileSync(client(id, 'form.html'), html) }

beforeEach(() => {
  groupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'form-version-'))
  write('f1', FORM())
  write('f2', FORM('Two').replace('id="f1"', 'id="f2"'))
  fs.writeFileSync(client('forms.json'), JSON.stringify([
    { id: 'f1', src: './assets/f1/form.html' },
    { id: 'f2', src: './assets/f2/form.html' }
  ]))
})
afterEach(() => fs.rmSync(groupDir, { recursive: true, force: true }))

describe('stampFormVersions', () => {
  it('stamps every listed form with the release version, leaving the rest of the file untouched', () => {
    stampFormVersions({ groupDir, version: '2026-11-26-14-30-05' })
    expect(version('f2')).toBe('2026-11-26-14-30-05')
    expect(read('f1')).toBe(FORM().replace('title="One">', 'title="One" form-version="2026-11-26-14-30-05">'))
  })

  it('replaces the version of the last release', () => {
    stampFormVersions({ groupDir, version: 'v1' })
    stampFormVersions({ groupDir, version: 'v2' })
    expect(version('f1')).toBe('v2')
    expect(read('f1').match(/form-version=/g)).toHaveLength(1)
  })

  it('stamps only the forms it is given (online survey release)', () => {
    stampFormVersions({ groupDir, formIds: ['f2'], version: 'v1' })
    expect(version('f1')).toBeUndefined()
    expect(version('f2')).toBe('v1')
  })

  it('writes nothing besides the forms: the release git tag is the record', () => {
    stampFormVersions({ groupDir, version: 'v1' })
    expect(fs.readdirSync(groupDir)).toEqual(['client'])
    expect(fs.readdirSync(client()).sort()).toEqual(['f1', 'f2', 'forms.json'])
  })

  it('skips a src outside client/<dir>/form.html and a missing file', () => {
    fs.writeFileSync(client('forms.json'), JSON.stringify([
      { id: 'up', src: './assets/../../x/form.html' },
      { id: 'gone', src: './assets/gone/form.html' },
      { id: 'f1', src: './assets/f1/form.html' }
    ]))
    stampFormVersions({ groupDir, version: 'v1' })
    expect(version('f1')).toBe('v1')
    expect(fs.existsSync(client('gone'))).toBe(false)
  })

  it('leaves a file with no tangy-form root untouched', () => {
    write('f1', '<div>not a form</div>')
    stampFormVersions({ groupDir, version: 'v1' })
    expect(read('f1')).toBe('<div>not a form</div>')
  })
})

describe('versionAt', () => {
  it('is the app version format, in UTC', () => {
    expect(versionAt(new Date('2026-11-26T14:30:05.123Z'))).toBe('2026-11-26-14-30-05')
  })
})
