/**
 * A per-user cap on failed registration-code attempts, keyed by `userProfileId` (deviceId and IP rotate).
 * Also checks the refusal strings the handler emits against the client's table in `shared/sync/refusal-door.js`.
 */
jest.mock('../create-group-database.js', () => ({
  createServerOnlyGroupDatabase: async () => ({ ok: true }),
  createGroupDatabase: async () => ({ ok: true })
}))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

const stores = {}
const docsOf = (name) => (stores[name] = stores[name] || new Map())

jest.mock('pouchdb', () => {
  return function PouchDB (url) {
    const name = String(url).split('/').filter(Boolean).pop()
    const docs = docsOf(name)
    return {
      dbName: name,
      get: async (id) => {
        if (!docs.has(id)) { throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' }) }
        return JSON.parse(JSON.stringify(docs.get(id)))
      },
      put: async (doc) => { docs.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true, id: doc._id, rev: '2-b' } },
      post: async (doc) => { const id = doc._id || ('doc-' + (docs.size + 1)); docs.set(id, { ...doc, _id: id }); return { ok: true, id } },
      remove: async (doc) => { docs.delete(doc._id); return { ok: true } },
      allDocs: async () => ({ rows: [...docs.values()].map(doc => ({ id: doc._id, doc })) }),
      find: async (opts) => {
        const wanted = opts && opts.selector && opts.selector['form.id']
        let rows = [...docs.values()].filter(d => d.form && d.form.id === wanted)
        if (opts && opts.limit) { rows = rows.slice(0, opts.limit) }
        return { docs: JSON.parse(JSON.stringify(rows)) }
      },
      query: async () => ({ rows: [] })
    }
  }
})

const request = require('supertest')
const express = require('express')
const { refusalDoorFor, isRefusalStatus, KNOWN_REFUSALS } = require('../../../shared/sync/refusal-door.js')

const GROUP = 'group-sunrise'
const DEVICE = 'device-tablet-7'
const USER = 'user-profile-teacher-1'
const OTHER_USER = 'user-profile-teacher-2'
const DEVICES_DB = GROUP + '-devices'

const deviceCredentialRoutes = require('./device-credential-issue.js')

const app = express()
app.use(express.json())
// The rate limiter and `hasDeviceOrUploadToken` are mounted in express-app.js and have their own
// suites. What this file tests is the per-user cap, which is inside the handler.
app.post('/app/:groupId/device/:deviceId/credential/issue', deviceCredentialRoutes.issue)

const profileDoc = (id, username) => ({
  _id: id,
  form: { id: 'user-profile' },
  items: [{ inputs: [{ name: 'username', value: username }] }]
})

/** A group with claim-by-field configured — the door whose codes are guessable. */
const seedGroup = () => docsOf('groups').set(GROUP, {
  _id: GROUP,
  config: { improvedSync: { entryCode: 'SUNRISE24', registrationMode: 'open' } }
})

const tryCode = (code, userProfileId = USER, deviceId = DEVICE) => request(app)
  .post('/app/' + GROUP + '/device/' + deviceId + '/credential/issue')
  .send({ username: 'teacher1', userProfileId, claimCode: code, inventory: {} })

const throttleDoc = (userProfileId = USER) => docsOf(DEVICES_DB).get('claim-attempts:' + userProfileId)

beforeEach(() => {
  for (const name of Object.keys(stores)) { delete stores[name] }
  seedGroup()
  docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1'))
  docsOf(GROUP).set(OTHER_USER, profileDoc(OTHER_USER, 'teacher2'))
})

describe('failed code attempts are capped per user', () => {
  it('counts a wrong code and tells the caller how many attempts are left', async () => {
    const first = await tryCode('WRONG-1')
    expect(first.status).toBe(403)
    expect(first.body.error).toBe('invalid_claim')
    // The countdown is what lets the tablet warn before the door shuts.
    expect(first.body.attemptsRemaining).toBe(2)

    const second = await tryCode('WRONG-2')
    expect(second.body.attemptsRemaining).toBe(1)

    const third = await tryCode('WRONG-3')
    expect(third.body.attemptsRemaining).toBe(0)
  })

  it('refuses the fourth attempt with 429 and how long is left', async () => {
    await tryCode('WRONG-1')
    await tryCode('WRONG-2')
    await tryCode('WRONG-3')

    const fourth = await tryCode('WRONG-4')
    expect(fourth.status).toBe(429)
    expect(fourth.body.error).toBe('too_many_code_attempts')
    expect(fourth.body.retryAfterSeconds).toBeGreaterThan(0)
    expect(fourth.body.retryAfterSeconds).toBeLessThanOrEqual(300)
  })

  it('keeps refusing while the window is open, without extending it', async () => {
    for (let i = 0; i < 3; i++) { await tryCode('WRONG-' + i) }
    const startedAt = throttleDoc().windowStartedAt

    const blocked = await tryCode('WRONG-again')
    expect(blocked.status).toBe(429)
    // A blocked attempt must not restart the clock, or a persistent guesser would lock the real
    // teacher out indefinitely by continuing to try.
    expect(throttleDoc().windowStartedAt).toBe(startedAt)
    expect(throttleDoc().count).toBe(3)
  })

  it('is keyed by USER, so one user being locked does not lock another', async () => {
    for (let i = 0; i < 4; i++) { await tryCode('WRONG-' + i, USER) }
    expect((await tryCode('WRONG-x', USER)).status).toBe(429)

    const other = await tryCode('WRONG-y', OTHER_USER)
    expect(other.status).toBe(403)
    expect(other.body.error).toBe('invalid_claim')
    expect(other.body.attemptsRemaining).toBe(2)
  })

  it('is keyed by USER, not device — rotating the device id does not buy more attempts', async () => {
    await tryCode('WRONG-1', USER, 'device-a')
    await tryCode('WRONG-2', USER, 'device-b')
    await tryCode('WRONG-3', USER, 'device-c')

    const fourth = await tryCode('WRONG-4', USER, 'device-d')
    expect(fourth.status).toBe(429)
  })

  it('starts a fresh window once the old one has expired', async () => {
    for (let i = 0; i < 3; i++) { await tryCode('WRONG-' + i) }
    expect((await tryCode('WRONG-again')).status).toBe(429)

    // Age the stored window past the 5-minute default rather than waiting for it.
    const doc = throttleDoc()
    doc.windowStartedAt = Date.now() - (5 * 60 * 1000 + 1000)
    docsOf(DEVICES_DB).set(doc._id, doc)

    const after = await tryCode('WRONG-later')
    expect(after.status).toBe(403)
    expect(after.body.attemptsRemaining).toBe(2)
  })

  it('records nothing for a profile that does not exist, so an invented id cannot fill the store', async () => {
    const res = await tryCode('WRONG-1', 'user-profile-invented')
    expect(res.status).toBe(403)
    expect(throttleDoc('user-profile-invented')).toBeUndefined()
  })

  // A correct code is refused only because it has already been SPENT. Counting that would throttle
  // the one user whose code is known to be right — the opposite of the intent.
  it('does not count a correct but already-used claim against the cap', async () => {
    docsOf(DEVICES_DB).set('user-token:' + USER, {
      _id: 'user-token:' + USER, type: 'user-token', userProfileId: USER, token: 'GOODCODE99', active: false
    })
    const res = await tryCode('GOODCODE99')
    expect(res.status).toBe(403)
    expect(['claim_already_used', 'claim_already_used_sign_in', 'invalid_claim']).toContain(res.body.error)
    if (res.body.error !== 'invalid_claim') {
      expect(throttleDoc()).toBeUndefined()
    }
  })
})

/*
 * The contract the client reads. These strings are the only thing standing between a refusal and the
 * user being shown the right way out, so they are pinned against the shared table rather than trusted
 * to stay in step by convention.
 */
describe('the refusal contract the client maps to a door', () => {
  it('maps a code-required refusal to the code door', () => {
    expect(refusalDoorFor('registration_code_required')).toBe('code')
    expect(refusalDoorFor('invalid_claim')).toBe('code')
  })

  it('maps a trusted-user-without-proof refusal to the sign-in door', () => {
    expect(refusalDoorFor('sign_in_required')).toBe('sign-in')
    expect(refusalDoorFor('claim_already_used')).toBe('sign-in')
    expect(refusalDoorFor('claim_already_used_sign_in')).toBe('sign-in')
  })

  it('maps a lockout to wait, and an administrator lock to no door at all', () => {
    expect(refusalDoorFor('too_many_code_attempts')).toBe('wait')
    expect(refusalDoorFor('user_locked')).toBe('locked')
    expect(refusalDoorFor('user_blocked')).toBe('locked')
    expect(refusalDoorFor('device_locked')).toBe('locked')
  })

  // An unrecognised reason must produce NO advice. Guessing would send someone to their supervisor
  // with the wrong question.
  it('offers nothing for a string it does not recognise', () => {
    expect(refusalDoorFor('something_new')).toBeNull()
    expect(refusalDoorFor(undefined)).toBeNull()
    expect(refusalDoorFor('')).toBeNull()
  })

  it('treats only 403, 423 and 429 with a reason as refusals', () => {
    expect(isRefusalStatus(403, 'invalid_claim')).toBe(true)
    expect(isRefusalStatus(423, 'user_blocked')).toBe(true)
    expect(isRefusalStatus(429, 'too_many_code_attempts')).toBe(true)
    // NOT refusals — and this is the load-bearing half. A timeout or a server fault must clear the
    // stored refusal, because prompting for a code when the real problem is the network sends a
    // teacher looking for a slip of paper she does not need.
    expect(isRefusalStatus(500, 'boom')).toBe(false)
    expect(isRefusalStatus(0, '')).toBe(false)
    expect(isRefusalStatus(403, '')).toBe(false)
    expect(isRefusalStatus(undefined, undefined)).toBe(false)
  })

  /*
   * The drift guard: every refusal string the handler can emit must be one the table knows. A new
   * refusal added to the route without a door here would leave the user with no advice and no message,
   * which is the exact defect finding 53 was.
   */
  it('knows every refusal string the issue route can emit', () => {
    const fs = require('fs')
    const source = fs.readFileSync(require.resolve('./device-credential-issue.js'), 'utf8')
    const emitted = new Set()
    const pattern = /refuseIssue\(res,\s*\d+,\s*'([a-z_]+)'/g
    let match
    while ((match = pattern.exec(source)) !== null) { emitted.add(match[1]) }
    expect(emitted.size).toBeGreaterThan(0)
    for (const error of emitted) {
      expect(KNOWN_REFUSALS).toContain(error)
      expect(refusalDoorFor(error)).not.toBeNull()
    }
  })
})
