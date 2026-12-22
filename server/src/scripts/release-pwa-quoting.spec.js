/**
 * Audit run-1 #14 — release-pwa.sh used its path variables unquoted, so `rm -r $RELEASE_DIRECTORY`
 * word-split on any space in the group or channel argument and removed whatever the pieces named.
 * Every use of a path variable outside an `echo` must be double-quoted.
 */
const fs = require('fs')
const path = require('path')

const lines = fs.readFileSync(path.join(__dirname, 'release-pwa.sh'), 'utf8').split(/\r?\n/)
const VARS = ['RELEASE_DIRECTORY', 'ARCHIVE_DIRECTORY', 'CONTENT_PATH', 'UUID']

describe('release-pwa.sh quotes its path variables (#14)', () => {
  test.each(VARS)('$%s is never used unquoted in a command', (name) => {
    const unquoted = lines
      .map((l, i) => ({ l: l.trim(), n: i + 1 }))
      .filter(({ l }) => l && !l.startsWith('#') && !l.startsWith('echo') && !/^[A-Z_]+=/.test(l))
      // Drop every double-quoted span; whatever still names the variable is unquoted.
      .filter(({ l }) => new RegExp(`\\$\\{?${name}\\b`).test(l.replace(/"[^"]*"/g, '')))
      .map(({ l, n }) => `${n}: ${l}`)
    expect(unquoted).toEqual([])
  })

  test('the script still removes and replaces the release directory', () => {
    const body = lines.join('\n')
    // The previous release is moved aside and removed only after the new one is in place.
    expect(body).toMatch(/rm -r "\$RELEASE_DIRECTORY\.previous"/)
    expect(body).toMatch(/mv \.pwa-temporary "\$RELEASE_DIRECTORY"/)
  })
})
