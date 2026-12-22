/**
 * What the registration-codes listing costs in profile reads: one read off the doc-carrying view, never `include_docs`
 * (which fetches each doc individually), service accounts filtered, and a group without the view still lists.
 * `../util/read-user-profiles.js` is deliberately not mocked.
 */

const trustStores = new Map()

jest.mock('./device-credential-issue.js', () => ({
  readImprovedSyncConfig: async () => global.__codesConfig || null,
  devicesDb: () => ({ allDocs: async () => ({ rows: [] }) }),
  ensureDevicesDb: async () => true,
  trustDocId: (id) => `user-trust:${id}`,
  writeUserToken: async () => {}
}))
jest.mock('../db.js', () => function FakeDB () { return {} })
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const { listRegistrationCodes } = require('./registration-codes.js')

const GROUP = 'group-test'

/** A stored `user-profile` response in the shape a real group holds. */
function profile (id, name, extra = {}) {
  return {
    _id: id,
    form: { id: 'user-profile' },
    items: [{ inputs: [{ name: 'name', value: name }] }],
    ...extra
  }
}

/**
 * A group database that RECORDS every query it is asked for. The recording is the point: the defect
 * was never a wrong answer, it was the number and shape of the reads taken to produce it.
 */
function recordingDb (docs, { viewMissing = false } = {}) {
  const queries = []
  return {
    queries,
    async query (view, options = {}) {
      queries.push({ view, options })
      if (view === 'userProfiles') {
        // Exactly how a group whose design doc has never been pushed answers.
        if (viewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        return { rows: docs.map(doc => ({ id: doc._id, key: doc._id, value: doc })) }
      }
      // The old keys-only view still answers, so a regression surfaces as an EXTRA recorded query
      // rather than as a crash. The count assertions are what bite.
      if (view === 'responsesByFormId') {
        return {
          rows: docs
            .filter(doc => doc.form && doc.form.id === options.key)
            .map(doc => ({ id: doc._id, key: doc.form.id, value: true, ...(options.include_docs ? { doc } : {}) }))
        }
      }
      return { rows: [] }
    }
  }
}

beforeEach(() => {
  trustStores.clear()
  global.__codesConfig = { registrationClaimField: 'teacher_no' }
})

describe('the registration-codes listing', () => {
  // THE ADMIT CASE, ON ITS OWN. A listing that throws or returns nothing passes every
  // "does not read too much" assertion below while being useless to the operator.
  it('lists the group\'s users', async () => {
    const db = recordingDb([profile('u1', 'Asha'), profile('u2', 'Binti')])

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.users.map(u => u.userProfileId).sort()).toEqual(['u1', 'u2'])
    expect(result.users.map(u => u.name).sort()).toEqual(['Asha', 'Binti'])
  })

  it('reads the profiles once, not once per door', async () => {
    const db = recordingDb([profile('u1', 'Asha')])

    await listRegistrationCodes(db, GROUP)

    const profileReads = db.queries.filter(q => q.view === 'userProfiles' || q.view === 'responsesByFormId')
    expect(profileReads.length).toBe(1)
  })

  // The whole defect in one assertion.
  it('never asks for include_docs', async () => {
    const db = recordingDb([profile('u1', 'Asha')])

    await listRegistrationCodes(db, GROUP)

    expect(db.queries.some(q => q.options && q.options.include_docs)).toBe(false)
  })

  it('reads from the doc-carrying view', async () => {
    const db = recordingDb([profile('u1', 'Asha')])

    await listRegistrationCodes(db, GROUP)

    expect(db.queries.map(q => q.view)).toContain('userProfiles')
  })

  // Moving the read must not move this filter with it. A service account offered a paper slip costs
  // the operator a decision on every round, for a profile that is never a person.
  it('still leaves service accounts off the list', async () => {
    const db = recordingDb([
      profile('u1', 'Asha'),
      profile('svc', 'Roster Importer', { serviceAccount: true }),
      profile('svc2', 'Roster Importer 2', { rosterServiceAccount: true })
    ])

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.users.map(u => u.userProfileId)).toEqual(['u1'])
  })

  // A missing view must not look like an empty group: views are pushed only on group creation and by
  // scripts/push-all-groups-views.js, so a swallowed 404 would tell the operator there are no users. Slow beats wrong.
  it('still lists when the view has not been pushed to the group', async () => {
    const db = recordingDb([profile('u1', 'Asha')], { viewMissing: true })

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.users.map(u => u.userProfileId)).toEqual(['u1'])
    expect(db.queries.map(q => q.view)).toEqual(['userProfiles', 'responsesByFormId'])
  })
})
