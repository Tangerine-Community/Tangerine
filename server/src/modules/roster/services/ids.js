/**
 * Deterministic short ids for location-list nodes: a hash of (level, sisId), so a re-run import yields the same id.
 * List nodes only; document `_id`s are random UUIDs with `sisId` as an indexed alias.
 */

const crypto = require('crypto')

const ID_LENGTH = 8

/**
 * @param {string} seed - stable input, conventionally `${level}::${sisId}`
 * @param {Set<string>} taken - ids already in use anywhere in the list
 * @returns {string} an id of ID_LENGTH base36 chars, not present in `taken`
 */
function shortIdFrom (seed, taken = new Set()) {
  let attempt = 0
  while (true) {
    const input = attempt === 0 ? String(seed) : `${seed}#${attempt}`
    const digest = crypto.createHash('sha256').update(input).digest('hex')
    // Base36 keeps ids short and readable while staying URL- and filename-safe.
    const id = BigInt('0x' + digest.slice(0, 24)).toString(36).slice(0, ID_LENGTH)
    if (!taken.has(id)) return id
    attempt++
    /* istanbul ignore if */
    if (attempt > 1000) throw new Error(`Could not generate a free node id for seed "${seed}"`)
  }
}

/**
 * May a supplied ministry code be used as the node id itself? Preferably yes, provided it is safe in a URL, a filename and a Mango index key.
 */
function usableAsNodeId (value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value)
}

/** Every id already used in a flattened list, so generation can avoid collisions. */
function collectTakenIds (flatLocations = []) {
  return new Set(flatLocations.map(node => node.id))
}

module.exports = { shortIdFrom, collectTakenIds, usableAsNodeId, ID_LENGTH }
