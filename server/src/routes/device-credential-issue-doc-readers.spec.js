/**
 * The trust-document rules every reader and writer shares: the states, what a document says, the one
 * refusal per state, and the one way a state is set on a document.
 */
const fs = require('fs')
const path = require('path')
const { TRUST_STATES, userTrustFromDoc, trustRefusal, applyTrustState, trustDocOwner, trustStateNeedsRepair } = require('./device-credential-issue-doc-readers')

describe('TRUST_STATES', () => {
  it('lists the four states', () => {
    expect(TRUST_STATES).toEqual(['trusted', 'unconfirmed', 'locked', 'blocked'])
  })

  it('is declared once in server/src: every other module imports it', () => {
    const hits = []
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'ui' || e.name === 'ui-src') { continue }
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!/\.(js|ts)$/.test(e.name) || /\.spec\./.test(e.name)) { continue }
        if (/\bconst TRUST_STATES\s*=\s*\[/.test(fs.readFileSync(p, 'utf8'))) { hits.push(path.relative(path.join(__dirname, '..'), p)) }
      }
    }
    walk(path.join(__dirname, '..'))
    expect(hits).toEqual([path.join('routes', 'device-credential-issue-doc-readers.js')])
  })
})

describe('userTrustFromDoc', () => {
  it('reads a known state and nothing else', () => {
    for (const s of TRUST_STATES) { expect(userTrustFromDoc({ syncTrustState: s })).toBe(s) }
    expect(userTrustFromDoc({})).toBeNull()
    expect(userTrustFromDoc({ syncTrustState: null })).toBeNull()
    expect(userTrustFromDoc({ syncTrustState: '' })).toBeNull()
    expect(userTrustFromDoc(null)).toBeNull()
  })

  it('reads a state it does not know as unconfirmed: on record, never trusted', () => {
    for (const bad of ['admin', 'Trusted', 'pending', 'bogus', 1, true, {}]) {
      expect(userTrustFromDoc({ syncTrustState: bad })).toBe('unconfirmed')
    }
  })
})

describe('trustStateNeedsRepair', () => {
  it('is true only for a stored state the readers do not know', () => {
    expect(trustStateNeedsRepair({ syncTrustState: 'Trusted' })).toBe(true)
    expect(trustStateNeedsRepair({ syncTrustState: 'pending' })).toBe(true)
    for (const s of TRUST_STATES) { expect(trustStateNeedsRepair({ syncTrustState: s })).toBe(false) }
    expect(trustStateNeedsRepair({})).toBe(false)
    expect(trustStateNeedsRepair(null)).toBe(false)
  })
})

describe('trustRefusal', () => {
  it('ADMIT: a trusted user is not refused', () => {
    expect(trustRefusal('trusted')).toBeNull()
  })

  it('a locked user gets 423 user_locked without wipe; a blocked one 423 user_blocked with wipe', () => {
    expect(trustRefusal('locked')).toEqual({ status: 423, body: { error: 'user_locked', drainAllowed: false, wipe: false } })
    expect(trustRefusal('blocked')).toEqual({ status: 423, body: { error: 'user_blocked', drainAllowed: false, wipe: true } })
  })

  it('unconfirmed, no record and an unknown state are all 401 user_not_trusted, unconfirmed', () => {
    for (const s of ['unconfirmed', null, undefined, 'admin']) {
      expect(trustRefusal(s)).toEqual({ status: 401, body: { error: 'user_not_trusted', trustState: 'unconfirmed' } })
    }
  })
})

describe('applyTrustState', () => {
  it('sets the state and stamps the time', () => {
    const doc = {}
    applyTrustState(doc, 'locked', 1234)
    expect(doc).toEqual({ syncTrustState: 'locked', updatedAt: 1234 })
  })

  it('a return to an active state ends the lockout: its spent final drain goes', () => {
    for (const s of ['trusted', 'unconfirmed']) {
      const doc = { syncTrustState: 'locked', drained: true, drainedAt: 1 }
      applyTrustState(doc, s, 5)
      expect(doc).toEqual({ syncTrustState: s, updatedAt: 5 })
    }
  })

  it('a lock or block keeps the drain record', () => {
    const doc = { syncTrustState: 'locked', drained: true, drainedAt: 1 }
    applyTrustState(doc, 'blocked', 5)
    expect(doc).toEqual({ syncTrustState: 'blocked', updatedAt: 5, drained: true, drainedAt: 1 })
  })
})

describe('trustDocOwner', () => {
  it('is the userProfileId field, else the id after the prefix', () => {
    expect(trustDocOwner({ _id: 'user-trust:p1', userProfileId: 'p1' })).toBe('p1')
    expect(trustDocOwner({ _id: 'user-trust:p2' })).toBe('p2')
  })
})
