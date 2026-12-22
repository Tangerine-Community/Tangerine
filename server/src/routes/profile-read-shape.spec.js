/**
 * The server must not read user profiles through `responsesByFormId` + `include_docs` (about 60ms a row; the doc-carrying `userProfiles` view is far faster).
 * The only permitted use is the 404 fallback in `util/read-user-profiles.js`.
 * If this fails, use `require('../util/read-user-profiles.js').readUserProfiles(db, groupId)`.
 */

const fs = require('fs')
const path = require('path')

const SERVER_SRC = path.join(__dirname, '..')

/** The one file allowed to spell it the slow way, and why. */
const ALLOWED = [path.join('util', 'read-user-profiles.js')]

/**
 * Does this source read profiles the slow way? Deliberately narrow: `responsesByFormId` and `include_docs` in the same call
 * (`allDocs({include_docs:true})` and keyed `limit: 1` reads are fine).
 */
function readsProfilesTheSlowWay (source) {
  const calls = source.match(/query\s*\([^)]*responsesByFormId[^)]*\)/gs) || []
  return calls.some(call => /include_docs\s*:\s*true/.test(call))
}

/** Every .js under server/src, excluding node_modules and the specs themselves. */
function sourceFiles (dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') { continue }
      sourceFiles(full, found)
    } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.spec.js')) {
      found.push(full)
    }
  }
  return found
}

describe('the detector itself', () => {
  // A static rule that cannot fail is worse than no rule: it reports a guarantee it does not give.
  it('catches the spelling that caused both incidents', () => {
    expect(readsProfilesTheSlowWay(
      "const r = await db.query('responsesByFormId', { key: 'user-profile', include_docs: true })"
    )).toBe(true)
  })

  it('catches it across a line break', () => {
    expect(readsProfilesTheSlowWay(
      "await db.query('responsesByFormId', {\n  key: PROFILE_FORM_ID,\n  include_docs: true\n})"
    )).toBe(true)
  })

  it('leaves the keys-only read alone -- that one is 0.24s and fine', () => {
    expect(readsProfilesTheSlowWay(
      "const r = await db.query('responsesByFormId', { key: 'user-profile' })"
    )).toBe(false)
  })

  it('leaves allDocs alone -- sequential over the by-id btree, not per row', () => {
    expect(readsProfilesTheSlowWay(
      "const r = await devicesDb(groupId).allDocs({ include_docs: true })"
    )).toBe(false)
  })
})

describe('the server source', () => {
  it('reads user profiles only through the doc-carrying view', () => {
    const offenders = sourceFiles(SERVER_SRC)
      .filter(file => !ALLOWED.some(allowed => file.endsWith(allowed)))
      .filter(file => readsProfilesTheSlowWay(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(SERVER_SRC, file))

    expect(offenders).toEqual([])
  })
})
