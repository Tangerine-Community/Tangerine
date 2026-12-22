// Teach hides a record archived by either flag (`archive` or `archived`); everything reads through `isArchived`.
// The scan below fails if a Teach service reads `.archive` on its own; design-doc maps are covered by karma.
const fs = require('fs')
const path = require('path')
const { isArchived, markArchived, clearArchived } = require('../../../../client/src/app/shared/_services/is-archived')

const ROOT = path.join(__dirname, '..', '..', '..', '..')

describe('client markArchived / clearArchived (the tablet writes BOTH flags while `archive` is retired)', () => {
  it('markArchived sets archive AND archived', () => {
    const doc = {}
    markArchived(doc)
    expect(doc).toEqual({ archive: true, archived: true })
  })
  it('clearArchived deletes both, so the record shows again', () => {
    const doc = { archive: true, archived: true, x: 1 }
    clearArchived(doc)
    expect(doc).toEqual({ x: 1 })
    expect(isArchived(doc)).toBe(false)
  })
})

describe('client isArchived', () => {
  it.each([['archive'], ['archived']])('a record archived by %s is archived', (flag) => {
    expect(isArchived({ [flag]: true })).toBe(true)
  })
  it('ADMIT: absent or false flags are not archived', () => {
    expect(isArchived({})).toBe(false)
    expect(isArchived({ archive: false, archived: false })).toBe(false)
    expect(isArchived(null)).toBe(false)
  })
})

// A bare READ of `.archive` (not a write `= true`, not a `delete`) outside the helper.
const BARE_READ = /\.archive\b(?!\s*=[^=])/
const FILES = [
  'client/src/app/class/_services/teach-api.service.ts',
  'client/src/app/class/_services/dashboard.service.ts',
  'client/src/app/class/class-config/class-config.component.ts',
  'client/src/app/class/class-config/class-config.component.html',
  'client/src/app/core/settings/settings/settings.component.ts',
  'client/src/app/core/settings/settings/settings.component.html',
  'client/src/app/class/class-form/class-form.component.ts',
  'client/src/app/class/dashboard/dashboard.component.ts',
  'client/src/app/shared/_services/coach-api.service.ts'
]

describe.each(FILES)('%s', file => {
  it('writes the archive state only through markArchived / clearArchived', () => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
    expect(src).not.toMatch(/\.archived?\s*=\s*(true|false)/)
    expect(src).not.toMatch(/delete\s+[\w.]+\.archived?\b/)
  })

  it('reads the archive state only through isArchived', () => {
    const offending = fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/)
      .map((line, i) => ({ line: line.trim(), n: i + 1 }))
      .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*') && !/^delete\b/.test(line) && BARE_READ.test(line))
    expect(offending).toEqual([])
  })
})

describe('enableDoc', () => {
  it('clears BOTH flags, or a class the editor archived could never be re-enabled on the tablet', () => {
    const src = fs.readFileSync(path.join(ROOT, 'client/src/app/class/_services/dashboard.service.ts'), 'utf8')
    const body = src.slice(src.indexOf('async enableDoc('), src.indexOf('async enableDoc(') + 600)
    expect(body).toMatch(/clearArchived\(doc\)/)
  })
  it('archiveDoc marks BOTH flags', () => {
    const src = fs.readFileSync(path.join(ROOT, 'client/src/app/class/_services/dashboard.service.ts'), 'utf8')
    const body = src.slice(src.indexOf('async archiveDoc('), src.indexOf('async archiveDoc(') + 400)
    expect(body).toMatch(/markArchived\(doc\)/)
  })
})
