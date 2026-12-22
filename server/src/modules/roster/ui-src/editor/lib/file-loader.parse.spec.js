/**
 * `parseFile` against the REAL SheetJS (this editor bundle's own `xlsx`), so what is pinned is what the
 * browser does with an uploaded file.
 *
 * A CSV cell that starts with `=` is parsed by SheetJS as a formula. A CSV holds no computed result, so the
 * cell came out EMPTY and a name like "=1+1 Zz Formula" was saved blank with no warning (rig, 2026-11-13).
 * Owner ruling: never import a formula. The parser keeps the text so the server can refuse that row (FORMULA_CELL) and show the value.
 */
const fs = require('fs')
const path = require('path')
const XLSX = require('xlsx')

const source = fs.readFileSync(path.join(__dirname, 'file-loader.js'), 'utf8')
  .replace(/^import \* as XLSX from 'xlsx'\s*$/m, '')
  .replace(/^export (?=(async )?function |const )/gm, '')
// eslint-disable-next-line no-new-func
const { parseFile, problemsToCsv } = new Function('XLSX', `${source}\nreturn { parseFile, problemsToCsv }`)(XLSX)

const fileOf = (text) => ({ arrayBuffer: async () => new TextEncoder().encode(text).buffer })

describe('parseFile -- a CSV cell starting with "=" is text', () => {
  it('keeps the cell exactly as written instead of dropping it', async () => {
    const { rowsBySheet, sheets } = await parseFile(fileOf('name,code\n=1+1 Zz Formula,A1\n'))
    expect(rowsBySheet[sheets[0]][0].name).toBe('=1+1 Zz Formula')
  })

  it('leaves ordinary cells alone (leading zeros kept)', async () => {
    const { rowsBySheet, sheets } = await parseFile(fileOf('name,code\nAsha,007\n'))
    expect(rowsBySheet[sheets[0]][0]).toMatchObject({ name: 'Asha', code: '007' })
  })
})

// The problems download echoes each refused value. A value starting with "=" (now refused as
// FORMULA_CELL) must not run as a formula when the operator opens that CSV in a spreadsheet.
describe('problemsToCsv -- formula characters are escaped', () => {
  it('prefixes a value starting with = + - or @ with a quote', () => {
    const csv = problemsToCsv([
      { sourceLine: 3, code: 'FORMULA_CELL', field: 'student_name', value: '=1+1 Zz', message: 'm' },
      { sourceLine: 4, code: 'X', field: 'phone', value: '+255 700', message: 'm' }
    ])
    expect(csv).toContain(`"'=1+1 Zz"`)
    expect(csv).toContain(`"'+255 700"`)
  })

  it('leaves ordinary values alone', () => {
    expect(problemsToCsv([{ sourceLine: 2, code: 'X', field: 'f', value: 'Asha', message: 'm' }]))
      .toContain('"Asha"')
  })
})

// rc-4 retest 2026-11-23 #66: a CSV saved as UTF-8 WITHOUT a byte-order mark was decoded as cp1252, so
// "Ng’ombe" was stored as "NgâOMBE" and "Claudé" as "ClaudÃ©". Roster files are UTF-8, with or without a BOM.
describe('parseFile -- a CSV is read as UTF-8', () => {
  const bytesOf = (text, bom) => {
    const body = new TextEncoder().encode(text)
    const out = new Uint8Array(body.length + (bom ? 3 : 0))
    if (bom) out.set([0xEF, 0xBB, 0xBF])
    out.set(body, bom ? 3 : 0)
    return { arrayBuffer: async () => out.buffer }
  }
  it.each([['without a BOM', false], ['with a BOM', true]])('%s keeps accented and curly-quote text', async (_label, bom) => {
    const { rowsBySheet, sheets, headersBySheet } = await parseFile(bytesOf('name,school\nZz Claudé Ng’ombe,SKZZ903\n', bom))
    expect(headersBySheet[sheets[0]]).toEqual(['name', 'school'])
    expect(rowsBySheet[sheets[0]][0]).toMatchObject({ name: 'Zz Claudé Ng’ombe', school: 'SKZZ903' })
  })

  it('still reads a legacy cp1252 CSV (not valid UTF-8) as before', async () => {
    const legacy = new Uint8Array([...new TextEncoder().encode('name\nZz Claud'), 0xE9, 0x0A])
    const { rowsBySheet, sheets } = await parseFile({ arrayBuffer: async () => legacy.buffer })
    expect(rowsBySheet[sheets[0]][0].name).toBe('Zz Claudé')
  })

  it('leaves an .xlsx workbook to SheetJS', async () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['name'], ['Zz Claudé Ng’ombe']]), 'S')
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
    const { rowsBySheet } = await parseFile({ arrayBuffer: async () => buf })
    expect(rowsBySheet.S[0].name).toBe('Zz Claudé Ng’ombe')
  })
})

// The OneRoster export writes a value starting with = + - @ (or a tab or CR) with a leading quote so a
// spreadsheet shows it as text (util/csv-safe). Reading that file back must give the original value.
describe('parseFile -- the export quote in front of a formula character is removed', () => {
  const parsed = async (text) => { const { rowsBySheet, sheets } = await parseFile(fileOf(text)); return rowsBySheet[sheets[0]] }

  it.each([
    ["'-AZIZ", '-AZIZ'],
    ["'+255 700", '+255 700'],
    ["'@home", '@home'],
    ["'=1+1 Zz", '=1+1 Zz']
  ])('%s reads as %s', async (cell, value) => {
    expect((await parsed(`name,code\n${cell},A1\n`))[0].name).toBe(value)
  })

  it('round-trips what csvSafe wrote', async () => {
    const { csvSafe } = require('../../../../../util/csv-safe')
    const names = ['-AZIZ', '=HYPERLINK("x")', 'Asha']
    const rows = await parsed('name\n' + names.map(n => `"${csvSafe(n).replace(/"/g, '""')}"`).join('\n') + '\n')
    expect(rows.map(r => r.name)).toEqual(names)
  })

  it.each([
    ["'Neill", "'Neill"],
    ["O'Neill", "O'Neill"],
    ["''-x", "''-x"]
  ])('admit: %s is left as %s', async (cell, value) => {
    expect((await parsed(`name,code\n${cell},A1\n`))[0].name).toBe(value)
  })
})
