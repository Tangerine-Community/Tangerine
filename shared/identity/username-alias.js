/**
 * The free username offered when the one a teacher typed already belongs to somebody else.
 * The suffix is random in 10-99 (a fixed scan would offer every losing tablet the same slot).
 * `isTaken(candidate)` is the caller's probe; the account write's `collision` answer stays the real safety net.
 */
const { validateNewUsername } = require('./username-rule.js')

// USERNAME_PATTERN allows 64 characters; leave room for `_NNN`.
const ROOT_MAX = 60

async function suggestAlias (base, isTaken, rng = Math.random) {
  const verdict = validateNewUsername(base)
  const root = (verdict.ok ? verdict.username : 'user').slice(0, ROOT_MAX)
  const pool = []
  for (let n = 10; n <= 99; n++) { pool.push(n) }
  while (pool.length) {
    const n = pool.splice(Math.floor(rng() * pool.length), 1)[0]
    const candidate = `${root}_${n}`
    if (!(await isTaken(candidate))) { return candidate }
  }
  for (let i = 0; i < 5; i++) {
    const candidate = `${root}_${100 + Math.floor(rng() * 900)}`
    if (!(await isTaken(candidate))) { return candidate }
  }
  return ''
}

module.exports = { suggestAlias }
