// Best-effort saves in `teach-api.service.ts` keep their try/catch but must not fail silently:
// every such catch logs with console.warn, and this scan fails if an empty one comes back.
const fs = require('fs')
const path = require('path')

const FILE = path.join(__dirname, '..', '..', '..', '..', 'client', 'src', 'app', 'class', '_services', 'teach-api.service.ts')

// A save call whose catch holds nothing but (optionally) a comment.
const SILENT_SAVE = /\b(saveDoc|saveAttendance|saveBehavior|saveScores)\([^)]*\);\s*\}\s*catch\s*\(\w*\)\s*\{\s*(\/\*[^*]*\*\/)?\s*\}/

describe('teach-api.service.ts best-effort saves are logged, never silent', () => {
  it('the scan recognises a silent save and admits a logged one', () => {
    expect(SILENT_SAVE.test('try { await this.dashboard.saveDoc(doc); } catch (e) { /* best effort */ }')).toBe(true)
    expect(SILENT_SAVE.test('try { await this.saveAttendance(register); } catch (e) {}')).toBe(true)
    expect(SILENT_SAVE.test("try { await this.dashboard.saveDoc(doc); } catch (e) { console.warn('x: ' + e.message); }")).toBe(false)
  })

  it('no save in teach-api.service.ts swallows its failure without a trace', () => {
    const offenders = fs.readFileSync(FILE, 'utf8').split(/\r?\n/)
      .map((line, i) => ({ line: line.trim(), n: i + 1 }))
      .filter(({ line }) => SILENT_SAVE.test(line))
      .map(({ line, n }) => n + ': ' + line)
    expect(offenders).toEqual([])
  })
})
