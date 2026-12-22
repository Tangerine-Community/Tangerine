const { escapeRegExp } = require('./safe-names.js')

/**
 * A username interpolated into a Mango `$regex` selector (`/users/byUsername`, `/groups/users/byGroupAndUsername`)
 * must be escaped to a literal, not validated: legacy usernames hold spaces and other characters the creation rule refuses.
 */

describe('escapeRegExp — the term is a term, never a pattern', () => {

  // ADMIT FIRST: an ordinary search must still find things, or "safe" just means "broken".
  it('leaves an ordinary name matching itself', () => {
    expect(new RegExp(escapeRegExp('janedoe')).test('janedoe')).toBe(true)
  })

  it('still matches as a SUBSTRING, which is what these endpoints are for', () => {
    expect(new RegExp(escapeRegExp('jane')).test('janedoe')).toBe(true)
    expect(new RegExp(`(?i)${escapeRegExp('jane')}`.replace('(?i)', ''), 'i').test('JaneDoe')).toBe(true)
  })

  it.each([
    ['jane doe'],
    ['jane.doe'],
    ['o\'brien'],
    ['jane+doe'],
    ['jane(1)'],
    ['jane[work]'],
    ['a|b'],
    ['jane$'],
    ['^jane'],
    ['jane*'],
    ['jane?']
  ])('keeps a hand-added name like %s matching itself exactly', (username) => {
    // These are the names nobody can remedy. Every one has to keep being findable.
    expect(new RegExp(escapeRegExp(username)).test(username)).toBe(true)
  })

  it('stops a bare dot matching every username, which is the enumeration', () => {
    const re = new RegExp(escapeRegExp('.'))
    expect(re.test('janedoe')).toBe(false)
    expect(re.test('jane.doe')).toBe(true)   // it is now a search for a literal dot
  })

  it.each([
    ['.*'],
    ['.+'],
    ['[a-z]'],
    ['^'],
    ['(.*)'],
    ['a|']
  ])('stops %s matching a name that does not contain it literally', (pattern) => {
    expect(new RegExp(escapeRegExp(pattern)).test('janedoe')).toBe(false)
  })

  it('renders a catastrophic pattern inert — a literal cannot backtrack', () => {
    const evil = '(a+)+$'
    const re = new RegExp(escapeRegExp(evil))
    const started = Date.now()
    expect(re.test('a'.repeat(40) + 'b')).toBe(false)
    expect(Date.now() - started).toBeLessThan(200)
  })

  it('escapes every character the regex engine treats as syntax', () => {
    const escaped = escapeRegExp('.*+?^${}()|[]\\')
    expect(() => new RegExp(escaped)).not.toThrow()
    expect(new RegExp(escaped).test('.*+?^${}()|[]\\')).toBe(true)
  })

  it('is safe on nothing at all', () => {
    expect(escapeRegExp(undefined)).toBe('')
    expect(escapeRegExp(null)).toBe('')
    expect(escapeRegExp('')).toBe('')
  })
})

/**
 * The rule, not the two call sites. Escaping the two selectors that exist today fixes today; the
 * next `$regex` somebody writes is the same defect again, and it will be written by somebody who
 * never read this file. Modelled on `security/no-shell-interpolation.spec.js`.
 */
describe('no Mango $regex is built from an unescaped interpolation', () => {

  const fs = require('fs')
  const path = require('path')

  function sourceFiles (dir, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (['node_modules', 'sync-protocol-2', 'coverage', 'out-tsc'].includes(entry.name)) { continue }
        sourceFiles(full, found)
      } else if (/\.(js|ts)$/.test(entry.name) && !/\.spec\.(js|ts)$/.test(entry.name)) {
        found.push(full)
      }
    }
    return found
  }

  it('finds no `$regex` line interpolating anything but escapeRegExp(...)', () => {
    const offenders = []
    for (const file of sourceFiles(path.join(__dirname, '..'))) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
      lines.forEach((line, i) => {
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) { return }
        if (!/\$regex/.test(line)) { return }
        // A template literal carrying a substitution that is not already escaped.
        const substitutions = line.match(/\$\{[^}]*\}/g) || []
        const raw = substitutions.filter(s => !/escapeRegExp\s*\(/.test(s))
        if (raw.length) { offenders.push(`${path.relative(path.join(__dirname, '..'), file)}:${i + 1} ${line.trim()}`) }
      })
    }
    expect(offenders).toEqual([])
  })
})
