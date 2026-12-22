/**
 * Owner 2026-11-25: one writer for a group's forms.json, called from every place that writes it, and
 * no whitespace or line drift between saves. Before this there were ~30 writers in four formats
 * (compact, 2-space, writeJson with a trailing newline, whatever the editor sent).
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { formsListText, writeFormsList, mutateFormsList } = require('./forms-list.js')

const SRC = path.join(__dirname, '..')
let dir, file
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forms-list-'))
  file = path.join(dir, 'forms.json')
})

describe('forms-list', () => {
  it('one format: 2-space indent, no trailing newline', () => {
    expect(formsListText([{ id: 'a' }])).toBe('[\n  {\n    "id": "a"\n  }\n]')
  })

  it('admit: writeFormsList writes that format and leaves no temp file', () => {
    writeFormsList(file, [{ id: 'a' }])
    expect(fs.readFileSync(file, 'utf8')).toBe(formsListText([{ id: 'a' }]))
    expect(fs.readdirSync(dir)).toEqual(['forms.json'])
  })

  it('refuses anything that is not an array, leaving the file alone', () => {
    writeFormsList(file, [{ id: 'a' }])
    expect(() => writeFormsList(file, { id: 'a' })).toThrow(/array/)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([{ id: 'a' }])
  })

  it('a save of an unchanged list is byte-identical (no drift)', () => {
    fs.writeFileSync(file, '[{"id":"a"}]\n')
    mutateFormsList(file, forms => forms)
    const once = fs.readFileSync(file, 'utf8')
    mutateFormsList(file, forms => forms)
    expect(fs.readFileSync(file, 'utf8')).toBe(once)
    expect(once).toBe(formsListText([{ id: 'a' }]))
  })

  it('mutateFormsList applies the change to the list as it is on disk now', () => {
    writeFormsList(file, [{ id: 'a' }])
    const changed = mutateFormsList(file, forms => [...forms, { id: 'b' }])
    expect(changed).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map(f => f.id)).toEqual(['a', 'b'])
  })

  it('a mutation that returns undefined writes nothing', () => {
    fs.writeFileSync(file, '[{"id":"a"}]')
    expect(mutateFormsList(file, () => undefined)).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe('[{"id":"a"}]')
  })
})

describe('forms.json has one server writer', () => {
  // Every server source that writes a file whose path names forms.json must do it through forms-list.js.
  function walk (rel, out = []) {
    for (const name of fs.readdirSync(path.join(SRC, rel))) {
      if (['node_modules', 'ui-src', 'ui', 'container'].includes(name)) continue
      const r = path.join(rel, name)
      if (fs.statSync(path.join(SRC, r)).isDirectory()) walk(r, out)
      else if (/\.(js|ts)$/.test(name) && !/\.spec\./.test(name)) out.push(r)
    }
    return out
  }
  const WRITE = /\b(writeFile|writeFileSync|writeJson|writeJsonSync|outputFile|outputJson)\s*\(\s*[^,]*forms(Path|\.json)/

  it('no file writes forms.json except forms-list.js', () => {
    const offenders = walk('.').filter(f => !f.endsWith(path.join('forms', 'forms-list.js')))
      .filter(f => WRITE.test(fs.readFileSync(path.join(SRC, f), 'utf8')))
    expect(offenders).toEqual([])
  })
})
