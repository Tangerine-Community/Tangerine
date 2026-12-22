/**
 * Trust is read only from the server-only store (`user-trust:<id>` in `{group}-devices`). A profile's
 * `syncTrustState` is read once, by the rc-5 upgrade backfill, and by no runtime path.
 */
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')

function runtimeFiles (dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (name === 'node_modules' || name.startsWith('.')) continue
    if (fs.statSync(full).isDirectory()) runtimeFiles(full, out)
    else if (/\.(js|ts)$/.test(name) && !/\.spec\.|\.integration\.|\.test\./.test(name)) out.push(path.relative(SRC, full).replace(/\\/g, '/'))
  }
  return out
}

describe('trust is read only from the trust store', () => {
  it('readLegacyProfileTrust is called only by the backfill', () => {
    const callers = runtimeFiles(SRC).filter(f => /readLegacyProfileTrust\s*\(/.test(read(f).replace(/async function readLegacyProfileTrust\s*\(/, '')))
    expect(callers).toEqual(['scripts/backfill-user-trust.js'])
  })

  it.each([
    ['modules/sync/controllers/sync-session/sync-session-v2.controller.ts', /profile\s*&&\s*profile\.syncTrustState/],
    ['access-user-ids/reconcile.js', /doc\.syncTrustState/]
  ])('%s does not read syncTrustState off a profile', (file, pattern) => {
    expect(read(file)).not.toMatch(pattern)
  })

  it('the legacy reader counts only a real user-profile doc', () => {
    const body = read('routes/device-credential-issue.js').split('async function readLegacyProfileTrust')[1].split(/\r?\n}\r?\n/)[0]
    expect(body).toMatch(/profile\.form\.id\s*!==\s*'user-profile'/)
  })
})
