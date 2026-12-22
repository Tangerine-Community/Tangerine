// The manifest route `GET /api/:groupId/sync/manifest`: which document ids this device may download, from the `syncManifest` index.
// Assert the admit case first (docs/TESTING.md); the device supplies no key (only a cursor and limit); the view mock is keyed by query range,
// not call order; and the mock is on `axios` and parses the real URL, since PouchDB's `db.query()` silently drops `startkey_docid`.
const express = require('express')
const request = require('supertest')

process.env.T_COUCHDB_ENDPOINT = 'http://admin:secret@couchdb:5984/'

let trustDocs = {}
let docs = {}
let viewByKey = {}       // JSON.stringify(startkey) -> array of responses, last one is sticky
let viewCalls = []

const EMPTY_WARM = { rows: [], update_seq: '73866-abc' }

// The trust store the credential middleware reads. It is a different database from the group, and
// keying by `<dbName>/<docId>` is what lets the cross-group test below detect the difference.
jest.mock('../db.js', () => jest.fn().mockImplementation((dbName) => ({
  get: (id) => {
    const key = `${dbName}/${id}`
    if (Object.prototype.hasOwnProperty.call(trustDocs, key)) { return Promise.resolve(trustDocs[key]) }
    if (Object.prototype.hasOwnProperty.call(docs, key)) { return Promise.resolve(docs[key]) }
    return Promise.reject({ status: 404, name: 'not_found' })
  }
})))

jest.mock('axios', () => ({ get: jest.fn() }))
const axios = require('axios')

// Decode the request back into the options it stands for, so the assertions stay readable — but
// decode it FROM THE URL, so an option the route never put on the wire cannot be asserted.
function answerFromUrl (url) {
  const params = new URL(url).searchParams
  const options = {
    startkey: JSON.parse(params.get('startkey')),
    endkey: JSON.parse(params.get('endkey')),
    limit: Number(params.get('limit')),
    stale: params.get('stale') === null ? undefined : params.get('stale'),
    startkey_docid: params.get('startkey_docid') === null ? undefined : params.get('startkey_docid'),
    skip: params.get('skip') === null ? undefined : Number(params.get('skip')),
    key: params.get('key') === null ? undefined : params.get('key')
  }
  viewCalls.push({ url, options })
  const queued = viewByKey[JSON.stringify(options.startkey)]
  if (!queued || !queued.length) { return Promise.resolve({ data: EMPTY_WARM }) }
  const next = queued.length > 1 ? queued.shift() : queued[0]
  if (next instanceof Error) { return Promise.reject(next) }
  return Promise.resolve({ data: next })
}

jest.mock('../device-credential', () => ({ ...jest.requireActual('../device-credential'), verifyDeviceAccessToken: jest.fn() }))
const { verifyDeviceAccessToken } = require('../device-credential')

jest.mock('../security/pull-scope.js', () => ({
  ...jest.requireActual('../security/pull-scope.js'),
  resolveSyncDetails: jest.fn()
}))
const { resolveSyncDetails } = require('../security/pull-scope.js')

// `validateGroupParam` is inline in `express-app.js:145-148`, not a module, so the same guard is
// reproduced here rather than imported. It is the app-level choke point every `:groupId` route sits
// behind, and the unsafe-group-id test below is meaningless without it.
const { isSafeGroupId } = require('../util/safe-names.js')

const GROUP = 'group-demo'
const ME = 'profile-me'
const CREATED_BY = JSON.stringify(['createdBy', ME])
const ASSIGNED = JSON.stringify(['assigned', ME])

// What `resolveSyncDetails` returns for a teacher on the own-records branch, with one pull-enabled
// form and one vetoed one. `formInfos` is the group's forms.json as `pull-scope.js` reads it.
function ownRecordsDetails (overrides = {}) {
  return {
    createdByUserId: ME,
    pullOwnRecordsOnly: true,
    deviceSyncLocations: [],
    collectedAtLocations: [],
    syncCreatedByMe: true,
    formInfos: [
      { id: 'student-registration', couchdbSyncSettings: { enabled: true, pull: true } },
      { id: 'usage-log', couchdbSyncSettings: { enabled: true, pull: false } }
    ],
    ...overrides
  }
}

function rows (pairs, updateSeq = '73866-abc') {
  return { rows: pairs.map(([id, formId]) => ({ id, key: ['createdBy', ME], value: formId })), update_seq: updateSeq }
}

function app () {
  const server = express()
  server.param('groupId', (req, res, next, value) =>
    isSafeGroupId(value) ? next() : res.status(400).send('Invalid group'))
  server.get('/api/:groupId/sync/manifest',
    require('../middleware/require-device-credential.js'),
    require('./group-sync-manifest.js'))
  return server
}

function get (query = '') {
  return request(app()).get(`/api/${GROUP}/sync/manifest${query}`).set('Authorization', 'Bearer token')
}

beforeEach(() => {
  jest.clearAllMocks()
  trustDocs = { [`${GROUP}-devices/user-trust:${ME}`]: { _id: `user-trust:${ME}`, syncTrustState: 'trusted' } }
  docs = { [`${GROUP}/${ME}`]: { _id: ME, form: { id: 'user-profile' } } }
  viewByKey = {}
  viewCalls = []
  axios.get.mockImplementation(answerFromUrl)
  verifyDeviceAccessToken.mockReturnValue({ userProfileId: ME, deviceId: 'device-1', groupId: GROUP })
  resolveSyncDetails.mockResolvedValue(ownRecordsDetails())
})

describe('GET /api/:groupId/sync/manifest — the admit case', () => {
  it('answers a trusted device with the ids the index holds for it', async () => {
    viewByKey[CREATED_BY] = [rows([['response-a', 'student-registration'], ['response-b', 'student-registration']])]
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.manifest).toBe(true)
    expect(res.body.ids).toEqual(expect.arrayContaining(['response-a', 'response-b']))
    expect(res.body.updateSeq).toBe('73866-abc')
    // A clustered sequence has many spellings for one state, so the client compares the NUMERIC
    // PREFIX, which is the sum of the per-shard sequences.
    expect(res.body.updateSeqPrefix).toBe(73866)
    expect(res.body.complete).toBe(true)
  })

  it('asks the index for every key the caller\'s scope resolves to, and only those', async () => {
    await get()
    const asked = viewCalls.map(call => JSON.stringify(call.options.startkey))
    expect(asked).toContain(CREATED_BY)
    expect(asked).toContain(ASSIGNED)
    expect(asked.every(key => key === CREATED_BY || key === ASSIGNED)).toBe(true)
  })

  it('collects ids across all of the caller\'s keys, not just the first', async () => {
    viewByKey[CREATED_BY] = [rows([['mine', 'student-registration']])]
    viewByKey[ASSIGNED] = [rows([['assigned-to-me', 'student-registration']])]
    const res = await get()
    expect(res.body.ids).toEqual(expect.arrayContaining(['mine', 'assigned-to-me']))
  })

  it('always adds the caller\'s own profile, which the view deliberately never emits', async () => {
    viewByKey[CREATED_BY] = [rows([['response-a', 'student-registration']])]
    const res = await get()
    expect(res.body.ids).toContain(ME)
  })

  it('adds the own profile even when syncCreatedByMe is false — withholding it strands the device', async () => {
    resolveSyncDetails.mockResolvedValue(ownRecordsDetails({ syncCreatedByMe: false }))
    const res = await get()
    expect(res.body.ids).toContain(ME)
    // ...and with that flag off the authorship key is not asked for at all.
    expect(viewCalls.map(c => JSON.stringify(c.options.startkey))).not.toContain(CREATED_BY)
  })
})

describe('the post-filter', () => {
  it('removes a document whose form is pull:false, and keeps one whose form is not listed at all', async () => {
    viewByKey[CREATED_BY] = [rows([
      ['kept', 'student-registration'],
      ['vetoed', 'usage-log'],
      ['unlisted', 'some-other-form'],
      ['formless', null]
    ])]
    const res = await get()
    expect(res.body.ids).toContain('kept')
    expect(res.body.ids).toContain('unlisted')   // absent from forms.json is NOT a veto
    expect(res.body.ids).toContain('formless')   // no form at all is NOT a veto
    expect(res.body.ids).not.toContain('vetoed')
  })
})

describe('the cold-index guard', () => {
  it('re-reads without stale when the index answers empty, and serves what the blocking read finds', async () => {
    viewByKey[CREATED_BY] = [{ rows: [], update_seq: '0-cold' }, rows([['a', 'student-registration']], '73866-warm')]
    viewByKey[ASSIGNED] = [{ rows: [], update_seq: '0-cold' }, { rows: [], update_seq: '73866-warm' }]
    const res = await get()
    expect(viewCalls.some(call => call.options.stale === 'ok')).toBe(true)
    expect(viewCalls.some(call => call.options.stale === undefined)).toBe(true)
    expect(res.body.ids).toContain('a')
    expect(res.body.updateSeq).toBe('73866-warm')
  })

  it('does not report a blank update_seq as sequence zero', async () => {
    // - `Number('')` is 0, and 0 is finite. Without an explicit guard a view response carrying no
    // `update_seq` reads as the LOWEST sequence there is, wins the minimum, and hands the device
    // `updateSeq: undefined` — a checkpoint that rewinds the changes feed to the start of time.
    viewByKey[CREATED_BY] = [{ rows: [{ id: 'a', key: ['createdBy', ME], value: 'student-registration' }], update_seq: '' }]
    viewByKey[ASSIGNED] = [{ rows: [], update_seq: '73866-abc' }]
    const res = await get()
    expect(res.body.updateSeq).toBe('73866-abc')
    expect(res.body.updateSeqPrefix).toBe(73866)
  })

  it('reports a genuinely empty manifest as complete, not as a cold index', async () => {
    const res = await get()
    expect(res.body.manifest).toBe(true)
    expect(res.body.complete).toBe(true)
    expect(res.body.ids).toEqual([ME])
  })

  it('does not treat a fully vetoed page as a cold index', async () => {
    // On SEF about 87 percent of documents are `pull: false` usage-log, so a page of nothing but
    // vetoed rows is the COMMON case. Keying the guard on the filtered count would make the
    // changes-feed fallback permanent.
    viewByKey[CREATED_BY] = [rows([['vetoed-1', 'usage-log'], ['vetoed-2', 'usage-log']])]
    await get()
    expect(viewCalls.every(call => call.options.stale === 'ok')).toBe(true)
  })
})

/**
 * The location-scoped branch: `manifestKeysFor` covers it as well as own-records (index agrees with `docInPullScope`).
 * The device still supplies no key; keys come from the scope the server resolved.
 */
const SCHOOL = { level: 'School', value: 'school-1' }
const LOCATION_KEY = JSON.stringify(['location', SCHOOL.level, SCHOOL.value, 'student-registration'])

function locationScopedDetails (overrides = {}) {
  return ownRecordsDetails({
    pullOwnRecordsOnly: false,
    deviceSyncLocations: [{ value: [SCHOOL] }],
    formInfos: [
      { id: 'student-registration', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } },
      { id: 'usage-log', couchdbSyncSettings: { enabled: true, pull: false, filterByLocation: true } }
    ],
    ...overrides
  })
}

describe('the scope gate — a location-scoped caller is served too', () => {
  it('ADMIT: answers a location-scoped device with the ids the index holds for it', async () => {
    resolveSyncDetails.mockResolvedValue(locationScopedDetails())
    viewByKey[LOCATION_KEY] = [rows([['at-my-school', 'student-registration']])]
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.manifest).toBe(true)
    expect(res.body.ids).toContain('at-my-school')
    // The own profile is added outside the view on BOTH branches — it carries the trust state and
    // the scope, so withholding it strands the device.
    expect(res.body.ids).toContain(ME)
    expect(res.body.complete).toBe(true)
  })

  it('asks the index for the routing, issue and own-record keys her scope resolves to', async () => {
    resolveSyncDetails.mockResolvedValue(locationScopedDetails())
    await get()
    const asked = viewCalls.map(call => JSON.stringify(call.options.startkey))
    expect(asked).toContain(LOCATION_KEY)
    expect(asked).toContain(JSON.stringify(['issue-all', SCHOOL.level, SCHOOL.value]))
    expect(asked).toContain(JSON.stringify(['issue-device', SCHOOL.level, SCHOOL.value, 'device-1']))
    expect(asked).toContain(CREATED_BY)
    expect(asked).toContain(ASSIGNED)
    // - NEVER THE BARE FORM KEY. `['form', <id>]` is the clause for a pull-enabled form with NO
    // location filter — it names every document of that form in the group, at every location, which
    // is precisely the match-all the location scope exists to prevent.
    expect(asked).not.toContain(JSON.stringify(['form', 'student-registration']))
    // And never a key for a form the group does not pull.
    expect(asked.some(key => key.indexOf('usage-log') !== -1)).toBe(false)
  })

  it('REFUSE: still declines when the scope cannot be resolved at all', async () => {
    resolveSyncDetails.mockResolvedValue(null)
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.manifest).toBe(false)
    expect(res.body.reason).toBe('scope-not-supported')
    expect(res.body.ids).toBeUndefined()
    expect(viewCalls).toHaveLength(0)
  })
})

describe('refusals', () => {
  it('refuses a request with no credential', async () => {
    const res = await request(app()).get(`/api/${GROUP}/sync/manifest`)
    expect(res.status).toBe(401)
    expect(viewCalls).toHaveLength(0)
  })

  it('refuses an unverifiable credential', async () => {
    verifyDeviceAccessToken.mockImplementation(() => { throw new Error('bad signature') })
    const res = await get()
    expect(res.status).toBe(401)
  })

  it('refuses a device whose trust has been revoked', async () => {
    trustDocs[`${GROUP}-devices/user-trust:${ME}`] = { _id: `user-trust:${ME}`, syncTrustState: 'blocked' }
    const res = await get()
    expect(res.status).toBe(423)
    expect(res.body.error).toBe('user_blocked')
  })

  it('refuses a credential minted for another group', async () => {
    // The trust record lives in the group's OWN -devices database, so a token that is valid
    // elsewhere finds nothing here.
    trustDocs = { 'group-other-devices/user-trust:profile-me': { syncTrustState: 'trusted' } }
    const res = await get()
    expect(res.status).toBe(401)
  })

  it('refuses an unsafe group id before any handler runs', async () => {
    const res = await request(app()).get('/api/..%2F_users/sync/manifest').set('Authorization', 'Bearer token')
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(viewCalls).toHaveLength(0)
  })
})

describe('the caller cannot widen the answer', () => {
  it('ignores a caller-supplied key and startkey, and derives the range from the credential', async () => {
    const res = await get('?key=%5B%22createdBy%22%2C%22someone-else%22%5D&startkey=%22a%22')
    expect(res.status).toBe(200)
    const asked = viewCalls.map(call => JSON.stringify(call.options.startkey))
    expect(asked).not.toContain(JSON.stringify(['createdBy', 'someone-else']))
    expect(asked).toContain(CREATED_BY)
    expect(viewCalls.every(call => call.options.key === undefined)).toBe(true)
  })
})

describe('paging', () => {
  it('returns a cursor when a page fills, and resumes from it without using skip as an offset', async () => {
    viewByKey[CREATED_BY] = [rows([
      ['doc-0', 'student-registration'],
      ['doc-1', 'student-registration'],
      ['doc-2', 'student-registration']
    ])]
    const first = await get('?limit=2')
    expect(first.body.complete).toBe(false)
    expect(first.body.cursor).toBeTruthy()
    expect(first.body.ids).toEqual(expect.arrayContaining(['doc-0', 'doc-1']))
    expect(first.body.ids).not.toContain('doc-2')

    viewByKey[CREATED_BY] = [rows([['doc-2', 'student-registration']])]
    viewCalls = []
    const second = await get(`?limit=2&cursor=${encodeURIComponent(first.body.cursor)}`)
    expect(second.body.ids).toContain('doc-2')
    // The own profile is added on the FIRST page only, or every page repeats it.
    expect(second.body.ids).not.toContain(ME)
    // - NEVER `skip=<offset>`: CouchDB walks the B-tree from the beginning, so page 100 costs 100x
    // page 1. This `skip: 1` steps past the cursor row itself, which `startkey_docid` includes.
    const resumed = viewCalls[0].options
    expect(resumed.startkey_docid).toBe('doc-1')
    expect(resumed.skip).toBe(1)
    // - AND IT IS ON THE WIRE. This is the assertion the old `db.query` mock could not make: the
    // driver dropped the option and the mock still saw it in the object it was handed.
    expect(viewCalls[0].url).toContain('startkey_docid=doc-1')
  })

  it('reads the view over raw HTTP, because PouchDB query() drops startkey_docid', async () => {
    await get()
    expect(axios.get).toHaveBeenCalled()
    const url = viewCalls[0].url
    expect(url).toContain(`${process.env.T_COUCHDB_ENDPOINT}${GROUP}/_design/syncManifest/_view/syncManifest`)
    expect(url).toContain('update_seq=true')
  })

  it('refuses a malformed cursor (400) rather than silently restarting from page 1', async () => {
    viewByKey[CREATED_BY] = [rows([['doc-0', 'student-registration']])]
    const res = await get('?cursor=not-base64-json')
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ manifest: false, reason: 'invalid-cursor' })
    expect(viewCalls).toEqual([])
  })
})
