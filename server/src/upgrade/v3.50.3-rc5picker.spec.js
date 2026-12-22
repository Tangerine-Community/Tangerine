/**
 * Upgrade v3.50.3-rc5picker gives existing groups the card-picker report: report-picker.js where missing,
 * and the shipped report form and editor dashboard over any unedited earlier default. With --force it
 * copies all three into every group.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { copyReportPicker } = require('./v3.50.3-rc5picker.js')

const ROOT = path.join(__dirname, '..', '..', '..')
const DEFAULT = path.join(ROOT, 'content-sets', 'default')
const FORM = 'client/reports/form.html'
const EDITOR = 'editor/index.html'
const PICKER = 'client/report-picker.js'
const old = (version, page) => fs.readFileSync(path.join(__dirname, '__fixtures__', `${page === FORM ? 'report-form' : 'report-dashboard'}.${version}.html`), 'utf8')
const CUSTOM = '<tangy-form id="reports"><p>our own report</p></tangy-form>'

describe('copyReportPicker', () => {
  let dir
  const write = (p, text) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text) }
  const read = p => fs.readFileSync(path.join(dir, p), 'utf8')
  const shipped = p => fs.readFileSync(path.join(DEFAULT, p), 'utf8')
  const run = (groupIds, force) => copyReportPicker({ groupsDir: dir, sourceDir: DEFAULT, groupIds, force })
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-picker-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it.each([
    ['2026-11-11', '2026-12-01'],
    ['2026-11-11', '2026-11-11'],
    ['2026-07-07', '2026-07-07']
  ])('replaces the unedited report form of %s and dashboard of %s, and adds report-picker.js', async (formVersion, editorVersion) => {
    write(`g/${FORM}`, old(formVersion, FORM))
    write(`g/${EDITOR}`, old(editorVersion, EDITOR))

    const result = await run(['g'])

    for (const page of [FORM, EDITOR, PICKER]) expect(read(`g/${page}`)).toBe(shipped(page))
    expect(result).toMatchObject({ copied: 3, kept: 0, failed: 0 })
  })

  it('leaves a group\'s pages alone when report-picker.js cannot be written', async () => {
    const earlierForm = old('2026-11-11', FORM)
    const earlierEditor = old('2026-11-11', EDITOR)
    write(`g/${FORM}`, earlierForm)
    write(`g/${EDITOR}`, earlierEditor)
    fs.mkdirSync(path.join(dir, 'g', PICKER))
    write(`h/${FORM}`, earlierForm)

    const result = await run(['g', 'h'])

    expect(read(`g/${FORM}`)).toBe(earlierForm)
    expect(read(`g/${EDITOR}`)).toBe(earlierEditor)
    expect(read(`h/${FORM}`)).toBe(shipped(FORM))
    expect(read(`h/${PICKER}`)).toBe(shipped(PICKER))
    expect(result).toMatchObject({ copied: 2, failed: 1 })
  })

  it('treats a CRLF copy of the earlier default as unedited', async () => {
    write(`g/${FORM}`, old('2026-11-11', FORM).replace(/\r?\n/g, '\r\n'))
    await run(['g'])
    expect(read(`g/${FORM}`)).toBe(shipped(FORM))
  })

  it('replaces an older report-picker.js without --force', async () => {
    write(`g/${PICKER}`, '(function () {})()')
    write(`g/${FORM}`, shipped(FORM))
    const result = await run(['g'])
    expect(read(`g/${PICKER}`)).toBe(shipped(PICKER))
    expect(result).toMatchObject({ copied: 1, kept: 0 })
  })

  it('treats an earlier default the editor stamped with form-version as unedited', async () => {
    write(`g/${FORM}`, old('2026-11-11', FORM).replace('<tangy-form id="reports"', '<tangy-form id="reports" form-version="2026-11-30-09-49-53"'))
    await run(['g'])
    expect(read(`g/${FORM}`)).toBe(shipped(FORM))
  })

  it('keeps an edited page, still adds report-picker.js, and reports what it kept', async () => {
    write(`g/${FORM}`, CUSTOM)
    write(`g/${EDITOR}`, old('2026-12-01', EDITOR) + '\n<p>local note</p>')

    const result = await run(['g'])

    expect(read(`g/${FORM}`)).toBe(CUSTOM)
    expect(read(`g/${EDITOR}`)).toContain('local note')
    expect(read(`g/${PICKER}`)).toBe(shipped(PICKER))
    expect(result).toMatchObject({ copied: 1, kept: 2, failed: 0 })
    expect(result.keptFiles).toEqual([`g/${FORM}`, `g/${EDITOR}`])
  })

  it('with force copies all three over edited pages', async () => {
    write(`g/${FORM}`, CUSTOM)
    write(`g/${EDITOR}`, CUSTOM)
    write(`g/${PICKER}`, 'old')

    const result = await run(['g'], true)

    for (const page of [FORM, EDITOR, PICKER]) expect(read(`g/${page}`)).toBe(shipped(page))
    expect(result).toMatchObject({ copied: 3, kept: 0, failed: 0 })
  })

  it('leaves an already-current group unchanged', async () => {
    for (const page of [FORM, EDITOR, PICKER]) write(`g/${page}`, shipped(page))
    expect(await run(['g'])).toMatchObject({ copied: 0, kept: 0, failed: 0 })
  })

  it('skips a folder that is not a group with a report', async () => {
    fs.mkdirSync(path.join(dir, 'not-a-group'), { recursive: true })
    expect(await run(['not-a-group'])).toMatchObject({ copied: 0, kept: 0, failed: 0 })
    expect(fs.existsSync(path.join(dir, 'not-a-group', PICKER))).toBe(false)
  })
})
