/**
 * Sync and admin sessions mint short-lived CouchDB users; expiry is a security control independent of any
 * sync protocol, and a name whose timestamp fails to parse must expire (NaN > limit is false), never retain.
 */
const {
  SESSION_USER_PREFIXES,
  sessionUserTimestamp,
  isExpiredSessionUser
} = require('./session-expiry.js')

const SYNC = 'syncUser-0009e77a-9953-44fd-b41a-9ff3caa833e6-1786778655433'
const ADMIN = 'adminUser-8056801a-f148-4c8f-8505-79632cc0bbda-1787579045393'
const NOW = 1787579045393 + 1000

describe('sessionUserTimestamp', () => {
  it('reads the issue time out of the names the platform actually generates', () => {
    expect(sessionUserTimestamp(SYNC)).toBe(1786778655433)
    expect(sessionUserTimestamp(ADMIN)).toBe(1787579045393)
  })

  it('is null when the name carries no parsable timestamp', () => {
    expect(sessionUserTimestamp('syncUser-nope')).toBe(null)
    expect(sessionUserTimestamp('syncUser')).toBe(null)
    expect(sessionUserTimestamp('')).toBe(null)
    expect(sessionUserTimestamp(undefined)).toBe(null)
  })

  it('does not depend on the timestamp being the 7th field', () => {
    // The old `split('-')[6]` reading breaks the moment the uuid shape changes, and it fails SILENTLY
    // by producing NaN. Read the timestamp as the LAST field, which is where it is written.
    expect(sessionUserTimestamp('syncUser-abc-1786778655433')).toBe(1786778655433)
    expect(sessionUserTimestamp('syncUser-a-b-c-d-e-f-g-1786778655433')).toBe(1786778655433)
  })
})

describe('isExpiredSessionUser', () => {
  const HOUR = 60 * 60 * 1000

  it('expires a session past its limit', () => {
    expect(isExpiredSessionUser(`org.couchdb.user:${SYNC}`, SYNC, NOW, 24 * HOUR)).toBe(true)
  })

  it('keeps a session inside its limit', () => {
    const fresh = `syncUser-0009e77a-9953-44fd-b41a-9ff3caa833e6-${NOW - HOUR}`
    expect(isExpiredSessionUser(`org.couchdb.user:${fresh}`, fresh, NOW, 24 * HOUR)).toBe(false)
  })

  it('EXPIRES a session whose timestamp cannot be parsed', () => {
    // The old code retained these forever, because `NaN > limit` is false. An account nobody can
    // date is an account nobody can vouch for; the safe direction is to remove it, and the device
    // simply starts a new session on its next sync.
    const weird = 'syncUser-no-timestamp-here'
    expect(isExpiredSessionUser(`org.couchdb.user:${weird}`, weird, NOW, 24 * HOUR)).toBe(true)
  })

  it('never touches a document that is not a session user', () => {
    expect(isExpiredSessionUser('_design/_auth', '_auth', NOW, 24 * HOUR)).toBe(false)
    expect(isExpiredSessionUser('org.couchdb.user:realperson', 'realperson', NOW, 24 * HOUR)).toBe(false)
    // A real human account whose name happens to end in digits must survive.
    expect(isExpiredSessionUser('org.couchdb.user:teacher-2024', 'teacher-2024', NOW, 24 * HOUR)).toBe(false)
  })

  it('recognises exactly the two session prefixes the platform mints', () => {
    expect(SESSION_USER_PREFIXES).toEqual(['syncUser-', 'adminUser-'])
  })
})

describe('the sweeper that calls this', () => {
  const fs = require('fs')
  const path = require('path')
  // Normalise line endings first: this repo is CRLF, and slicing on a bare '\n  }' silently matches
  // the wrong offset against '\r\n', which made this spec read an empty method body.
  const source = fs.readFileSync(path.join(__dirname, '..', 'app.service.ts'), 'utf8')
    .split(/\r?\n/).join(String.fromCharCode(10))
  // Anchor on the DEFINITION, not the name: the call site `this.keepAliveSessionSweeper()` appears
  // earlier in the file, and anchoring on the bare name read that one-line call instead of the body.
  const rest = source.slice(source.indexOf('async keepAliveSessionSweeper'))
  const end = rest.indexOf(String.fromCharCode(10) + '  }')
  // Strip line comments: the method's own comment explains the defect by naming `enabledModules`,
  // and a source scan that reads comments as code fails on its own documentation.
  const sweeper = (end === -1 ? rest : rest.slice(0, end))
    .split(String.fromCharCode(10))
    .map(line => line.replace(/(^|\s)\/\/.*/, '$1'))
    .join(String.fromCharCode(10))

  it('is registered unconditionally, not behind an enabled-module check', () => {
    // The whole defect: `if (config.enabledModules.includes('sync-protocol-2'))` around the
    // setInterval meant no installation without SP2 ever expired a credential.
    expect(sweeper).not.toMatch(/enabledModules/)
  })

  it('still expires both kinds of session', () => {
    expect(sweeper).toContain('expireSyncSessions')
    expect(sweeper).toContain('expireAdminCouchdbSessions')
  })

  // An un-awaited rejection inside setInterval escapes its try/catch and, on Node 15+, kills the
  // process. The sweeper must go through sweepSessions, which awaits and catches each step.
  it('runs its steps through sweepSessions', () => {
    expect(sweeper).toMatch(/sweepSessions\(/)
  })
})

describe('sweepSessions', () => {
  const { sweepSessions } = require('./session-expiry.js')

  it('admit: runs every step', async () => {
    const ran = []
    await sweepSessions([async () => ran.push('a'), async () => ran.push('b')], { error: () => {} })
    expect(ran).toEqual(['a', 'b'])
  })

  it('a rejecting step is logged, does not reject, and the next step still runs', async () => {
    const logged = []
    const ran = []
    await expect(sweepSessions([
      async () => { throw new Error('couch down') },
      async () => ran.push('b')
    ], { error: (e) => logged.push(e.message) })).resolves.toBeUndefined()
    expect(logged).toEqual(['couch down'])
    expect(ran).toEqual(['b'])
  })
})
