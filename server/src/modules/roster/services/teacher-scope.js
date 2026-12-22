/**
 * The one rule for which schools a trust document lists and each one's sync direction; pure, no I/O.
 * Both the dry-run planner and the apply-time writer (`ensureTrust`) call `nextScope`.
 */
const { sanitizeScope } = require('../../../routes/device-credential-issue-doc-readers.js')

const SYNC_MODES = ['default', 'assignment', 'location']

/** The school an entry is about: the leaf of its path. */
function scopeKey (entry) {
  return entry.path[entry.path.length - 1].value
}

const labelOf = entry => entry.path[entry.path.length - 1].label || scopeKey(entry)
const pulls = entry => entry.direction === 'down' || entry.direction === 'both'
const sameSet = (a, b) => a.length === b.length && a.every((item, i) => item === b[i])

/**
 * @param {object} args
 * @param {Array} args.existing - the stored `syncScope` (may hold malformed entries; they are dropped)
 * @param {Array} args.fileEntries - one `scopeEntryFrom` entry per school the file gives this person
 * @param {'default'|'assignment'|'location'} args.syncMode
 * @param {boolean} args.addLocations - true: add the file's schools; false: the file's schools replace
 * @returns {{scope: Array, changed: boolean, added: string[], removed: string[], redownload: boolean}}
 */
function nextScope ({ existing = [], fileEntries = [], syncMode = 'default', addLocations = false } = {}) {
  const before = sanitizeScope(existing)
  const seen = new Set()
  // A malformed file entry is dropped too: in replace mode it would otherwise become the whole new scope,
  // and the sanitising write would then store an empty one -- wiping a good scope on a bad path.
  const fromFile = sanitizeScope(fileEntries).filter(entry => !seen.has(scopeKey(entry)) && seen.add(scopeKey(entry)))
  if (fromFile.length === 0) return { scope: before, changed: false, added: [], removed: [], redownload: false }

  const beforeByKey = new Map(before.map(entry => [scopeKey(entry), entry]))
  const schools = addLocations
    ? [...before, ...fromFile.filter(entry => !beforeByKey.has(scopeKey(entry)))]
    : fromFile

  const scope = schools.map(entry => {
    if (syncMode === 'assignment') return Object.assign({}, entry, { direction: 'up', collectedAt: false })
    if (syncMode === 'location') return Object.assign({}, entry, { direction: 'both', collectedAt: true })
    return beforeByKey.get(scopeKey(entry)) || Object.assign({}, entry, { direction: 'up', collectedAt: false })
  })

  const signature = entries => entries.map(e => `${scopeKey(e)}|${e.direction}|${e.collectedAt === true}`).sort()
  // What the pull selector is built from (resolve-pull-scope.js): the pull-capable paths AND which of them
  // also match on `collectedAt`. Any difference there is a new selector, which is a full re-download.
  const pullSignature = entries => entries.filter(pulls).map(e => `${scopeKey(e)}|${e.collectedAt === true}`).sort()

  const afterKeys = new Set(scope.map(scopeKey))
  return {
    scope,
    changed: !sameSet(signature(before), signature(scope)),
    added: scope.filter(entry => !beforeByKey.has(scopeKey(entry))).map(labelOf),
    removed: before.filter(entry => !afterKeys.has(scopeKey(entry))).map(labelOf),
    redownload: !sameSet(pullSignature(before), pullSignature(scope))
  }
}

module.exports = { SYNC_MODES, scopeKey, nextScope }
