// The editor's Archive / Unarchive buttons must write both `archive` and `archived`, since either flag hides a record.
// The editor's helper is pure TypeScript; ts-jest lets this server spec require it.
const fs = require('fs')
const path = require('path')

const { isArchived, markArchived, clearArchived } = require('../../../../editor/src/app/shared/_services/is-archived')

describe('editor markArchived / clearArchived', () => {
  it('markArchived sets archive AND archived', () => {
    const doc = { x: 1 }
    markArchived(doc)
    expect(doc).toEqual({ x: 1, archive: true, archived: true })
  })
  it('clearArchived removes BOTH flags, so a Teach archive:true does not survive an editor Unarchive', () => {
    const doc = { archive: true, archived: true, x: 1 }
    clearArchived(doc)
    expect(doc).toEqual({ x: 1 })
    expect(isArchived(doc)).toBe(false)
  })
  it.each([['archive'], ['archived']])('a record archived by %s alone is archived', (flag) => {
    expect(isArchived({ [flag]: true })).toBe(true)
  })
  it('ADMIT: absent or false flags are not archived', () => {
    expect(isArchived({})).toBe(false)
    expect(isArchived({ archive: false, archived: false })).toBe(false)
  })
})

// Editor screens that archive or unarchive a form response document.
const WRITERS = [
  'editor/src/app/groups/responses/responses.component.ts',
  'editor/src/app/groups/group-uploads-view/group-uploads-view.component.ts',
  'editor/src/app/tangy-forms/tangy-forms-player/tangy-forms-player.component.ts',
]
const ROOT = path.join(__dirname, '../../../..')

describe.each(WRITERS)('%s', (rel) => {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  it('never writes a single archive flag on its own', () => {
    expect(src).not.toMatch(/\.archived?\s*=\s*(true|false)/)
    const single = src.replace(/archive\s*:\s*true\s*,\s*archived\s*:\s*true/g, '')
    expect(single).not.toMatch(/[{,]\s*archived\s*:\s*(true|false)\s*}/)
  })
  it('archives through markArchived (or sends both flags)', () => {
    expect(src).toMatch(/markArchived\(|archive\s*:\s*true\s*,\s*archived\s*:\s*true/)
  })
})

// Which button shows (Archive / Unarchive) and the "Already archived" guards must see EITHER flag:
// tablets not yet on the new build still write only `archive`.
const READERS = [
  'editor/src/app/tangy-forms/tangy-forms-player/tangy-forms-player.component.html',
  'editor/src/app/groups/group-uploads-view/group-uploads-view.component.html',
]
describe.each(READERS)('%s', (rel) => {
  it('reads the archive state only through isArchived', () => {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    expect(src).not.toMatch(/\.archived\b/)
    expect(src).toMatch(/isArchived\(/)
  })
})
describe('tangy-forms-player archive / unarchive guards', () => {
  it('read the archive state only through isArchived', () => {
    const src = fs.readFileSync(path.join(ROOT, WRITERS[2]), 'utf8')
    const body = src.slice(src.indexOf('async archive()'), src.indexOf('async unarchive()') + 900)
    expect(body).not.toMatch(/this\.response\.archived\b/)
  })
})
describe('group-uploads-view edit lock', () => {
  it('reads the archive state through isArchived', () => {
    const src = fs.readFileSync(path.join(ROOT, WRITERS[1]), 'utf8')
    expect(src).not.toMatch(/this\.formResponse\.archived\b/)
  })
})
