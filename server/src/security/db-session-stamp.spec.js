/**
 * Readiness needs both transports to leave a mark; `/db` cannot stamp itself, so the session-URL mint is the
 * choke point: any file that builds a `/db/<group>` session URL must also stamp.
 */
const fs = require('fs')
const path = require('path')

const MODULES = path.join(__dirname, '..', 'modules')

function sourceFiles (dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') { continue }
      out.push(...sourceFiles(full))
    } else if (/\.ts$/.test(entry.name) && !/\.spec\.ts$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

// Line comments only: a `/* */` sweep swallows a file on one unbalanced JSDoc, and this repo is CRLF,
// so `.*$` does not reach past the `\r`.
const stripComments = (text) => text
  .split(/\r?\n/)
  .filter(line => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
  .join('\n')

describe('every /db session minter stamps the device', () => {
  const minters = sourceFiles(MODULES)
    .map(file => ({ file, code: stripComments(fs.readFileSync(file, 'utf8')) }))
    .filter(({ code }) => code.includes('/db/${groupId}'))

  it('finds the minters at all, so an empty sweep cannot pass this suite', () => {
    // If `/db` is finally closed and the minters are deleted, this fails and the whole file should go
    // with them — not be relaxed to zero.
    expect(minters.length).toBeGreaterThan(0)
  })

  it.each(minters.map(m => [path.relative(MODULES, m.file), m]))('%s stamps dbSyncLastSeen', (_name, minter) => {
    expect(minter.code).toContain('markDbSyncSeen')
  })
})
