/**
 * An ambiguous claim (a claim-by-field value matching two profiles) must say so in the `issue()` route, not fall through to `invalid_claim`.
 * A new refusal reason must also be added to `shared/sync/refusal-door.js`. An ambiguous code is not a wrong code: it must not count against the guess cap.
 */
jest.mock('../create-group-database.js', () => ({
  createServerOnlyGroupDatabase: async () => ({ ok: true }),
  createGroupDatabase: async () => ({ ok: true })
}))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('../device-credential', () => ({
  issueDeviceCredential: async () => ({ accessToken: 'access-token', refreshToken: 'refresh-token' }),
  refreshDeviceAccessToken: async () => ({}),
  verifyDeviceRefreshToken: async () => null
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({}),
  verifyAccountPassword: async () => ({ ok: false }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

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
        const rows = [...docs.values()].filter(d => d.form && d.form.id === wanted)
        return { docs: JSON.parse(JSON.stringify(rows)) }
      },
      // Door C reads the profiles through this view, so the fake has to serve it — an empty result
      // would make every claim resolve to 'no match' and the ambiguity could never be reached.
      query: async (view, options = {}) => {
        // Doc-carrying view (key = doc id, value = whole doc) for Door C's keyed lookup; `{rows: []}` would model an existing empty view
        // (fallback only on 404). First named input wins and blank/null/object values emit nothing, as in group-views.js.
        if (view === 'profileByFieldValue') {
          const pbfvRows = []
          for (const pbfvDoc of Array.from(docs.values()).filter(d => d.form && d.form.id === 'user-profile')) {
            const pbfvSeen = []
            for (const pbfvItem of (pbfvDoc.items || [])) {
              for (const pbfvInput of (pbfvItem.inputs || [])) {
                if (!pbfvInput || !pbfvInput.name || pbfvSeen.indexOf(pbfvInput.name) !== -1) { continue }
                pbfvSeen.push(pbfvInput.name)
                if (pbfvInput.value === null || pbfvInput.value === undefined || typeof pbfvInput.value === 'object') { continue }
                const pbfvValue = String(pbfvInput.value).trim()
                if (!pbfvValue) { continue }
                if (options.key === undefined || (options.key[0] === pbfvInput.name && options.key[1] === pbfvValue)) {
                  pbfvRows.push({ id: pbfvDoc._id, key: [pbfvInput.name, pbfvValue], value: pbfvDoc })
                }
              }
            }
          }
          return { rows: pbfvRows }
        }
        // The legacy door: a token still sitting on the profile as a plain field. Keyed, because a typed
        // claim-by-field code is tried as a token BEFORE it is tried as a field value.
        if (view === 'profileByRegistrationToken') {
          return {
            rows: Array.from(docs.values())
              .filter(d => d.form && d.form.id === 'user-profile' && String(d.registrationToken || '').trim())
              .filter(d => options.key === undefined || String(d.registrationToken).trim() === options.key)
              .map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d }))
          }
        }
        if (view === 'userProfiles') { return { rows: Array.from(docs.values()).filter(doc => doc.form && doc.form.id === 'user-profile').map(doc => ({ id: doc._id, key: doc._id, value: doc })) } }
        if (view !== 'responsesByFormId') { return { rows: [] } }
        return {
          rows: [...docs.values()]
            .filter(doc => doc.form && doc.form.id === options.key)
            .map(doc => ({ id: doc._id, doc }))
        }
      }
    }
  }
})

const request = require('supertest')
const express = require('express')
const { refusalDoorFor, KNOWN_REFUSALS } = require('../../../shared/sync/refusal-door.js')

const GROUP = 'group-pemba'
const DEVICE = 'device-tablet-3'
const HER = 'user-profile-fatma'
const NAMESAKE = 'user-profile-fatma-other'
const SHARED_PHONE = '0777171130'
const DEVICES_DB = GROUP + '-devices'

/**
 * An administrator mints a personal code for this profile; Door C admits only minted profiles, so without it
 * the pair below never reaches the ambiguous branch.
 */
const mint = (userProfileId, token) => docsOf(DEVICES_DB).set('user-trust:' + userProfileId, {
  _id: 'user-trust:' + userProfileId,
  type: 'user-trust',
  userProfileId,
  registrationToken: token,
  registrationTokenActive: true
})

const deviceCredentialRoutes = require('./device-credential-issue.js')

const app = express()
app.use(express.json())
app.post('/app/:groupId/device/:deviceId/credential/issue', deviceCredentialRoutes.issue)

const profileWithPhone = (id, phone) => ({
  _id: id,
  form: { id: 'user-profile' },
  items: [{ inputs: [{ name: 'phone', value: phone }] }]
})

/**
 * The live SEF posture: the lock is ON with no entry code configured, so claim-by-field is the only
 * door. This is what turns an unhandled `ambiguous` into `registration_code_required` — the verdict
 * falls through to an entry-code check in a group where no entry code exists.
 */
const seedGroup = () => docsOf('groups').set(GROUP, {
  _id: GROUP,
  config: { improvedSync: { entryCode: '', registrationMode: 'closed', registrationClaimField: 'phone' } }
})

const claim = (code, userProfileId = HER) => request(app)
  .post('/app/' + GROUP + '/device/' + DEVICE + '/credential/issue')
  .send({ username: 'fatma', userProfileId, claimCode: code, inventory: {} })

beforeEach(() => {
  for (const name of Object.keys(stores)) { delete stores[name] }
  seedGroup()
})

describe('a claim that matches two profiles', () => {
  beforeEach(() => {
    docsOf(GROUP).set(HER, profileWithPhone(HER, SHARED_PHONE))
    docsOf(GROUP).set(NAMESAKE, profileWithPhone(NAMESAKE, SHARED_PHONE))
    mint(HER, 'MINTEDHER')
    mint(NAMESAKE, 'MINTEDNAM')
  })

  it('is refused AS ambiguous, not as a missing registration code', async () => {
    const response = await claim(SHARED_PHONE)

    expect(response.status).toBe(403)
    expect(response.body.error).toBe('claim_ambiguous')
    // The whole point: measured before the fix, this answered `invalid_claim` — "your code is wrong"
    // for a code that is right and shared.
    expect(response.body.error).not.toBe('invalid_claim')
  })

  it('does not count against her guess allowance — the code she gave was right', async () => {
    await claim(SHARED_PHONE)

    expect(docsOf(DEVICES_DB).get('claim-attempts:' + HER)).toBeUndefined()
  })

  it('offers a door the client can act on', () => {
    // A reason the table does not know maps to null, which is "nothing to offer" — so a new refusal
    // string that never reaches this table leaves the teacher with a message and no way forward.
    expect(KNOWN_REFUSALS).toContain('claim_ambiguous')
    // A personal code resolves against a MINTED TOKEN rather than a profile field, so it is the one
    // door a shared phone number cannot block.
    expect(refusalDoorFor('claim_ambiguous')).toBe('code')
  })
})

describe('a claim that matches exactly one profile', () => {
  // ADMIT FIRST. A refusal test alone passes just as happily against a handler that refuses
  // everyone, which is how four earlier findings survived their own tests.
  it('still issues a trusted credential', async () => {
    docsOf(GROUP).set(HER, profileWithPhone(HER, SHARED_PHONE))
    docsOf(GROUP).set(NAMESAKE, profileWithPhone(NAMESAKE, '0777000000'))
    mint(HER, 'MINTEDHER')

    const response = await claim(SHARED_PHONE)

    expect(response.status).toBe(200)
    expect(response.body.ok).toBe(true)
    expect(response.body.trustState).toBe('trusted')
  })
})
