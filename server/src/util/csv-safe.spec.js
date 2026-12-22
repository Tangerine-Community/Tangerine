/**
 * Run-3 #26. CSV exports wrote tablet-entered text as-is, so an answer like `=HYPERLINK(...)` or
 * `@SUM(...)` became a live formula when an admin opened the export in Excel or Sheets. Text that a
 * spreadsheet would read as a formula gets a leading apostrophe; numbers, including negatives, do not.
 */
const fs = require('fs')
const path = require('path')
const { csvSafe } = require('./csv-safe.js')

describe('csvSafe', () => {
  it.each(['=1+1', '+cmd', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '=HYPERLINK("http://x","y")'])('neutralises %j', v => {
    expect(csvSafe(v)).toBe(`'${v}`)
  })

  it.each(['-5', '+5', '-3.25', 'hello', 'a=b', '', '12'])('leaves %j alone', v => {
    expect(csvSafe(v)).toBe(v)
  })

  it('leaves non-strings alone', () => {
    expect(csvSafe(-5)).toBe(-5)
    expect(csvSafe(undefined)).toBe(undefined)
    expect(csvSafe(null)).toBe(null)
  })

  it('both data exports encode rows through csvSafe', () => {
    for (const f of ['../scripts/generate-csv/batch.js', '../scripts/generate-csv-data-set/batch.js']) {
      const src = fs.readFileSync(path.join(__dirname, f), 'utf8')
      expect(src).toMatch(/new CSV\(\[row\.map\(csvSafe\)\]\)\.encode\(\)/)
    }
  })
})
