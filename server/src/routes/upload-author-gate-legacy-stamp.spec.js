/**
 * callerRefusal in a legacy group: the caller proves no identity, so a stored record with no createdBy may be
 * relayed unchanged but never stamped or deleted. Profiles carry no createdBy and keep uploading.
 */
jest.mock('./device-credential-issue.js', () => ({
  readImprovedSyncConfig: async (groupId) => (groupId === 'group-improved' ? { mode: 'improved' } : { mode: 'legacy' }),
  isCodeRequired: () => false,
  readUserTrust: async () => null
}))
jest.mock('../device-credential', () => ({ verifyDeviceAccessToken: () => null, credentialIsForGroup: async () => true }))
jest.mock('../db.js', () => function DB () { return { get: async () => { throw Object.assign(new Error('missing'), { status: 404 }) } } })

const { callerRefusal } = require('./upload-author-gate.js')

const LEGACY = 'group-legacy'
const req = { header: () => '' }
const response = (over = {}) => ({ _id: 'r-1', collection: 'TangyFormResponse', form: { id: 'form-maths' }, items: [], ...over })
const profile = (over = {}) => ({ _id: 'p-1', collection: 'TangyFormResponse', form: { id: 'user-profile' }, items: [], ...over })

describe('legacy group upload of a stored record with no createdBy', () => {
  const stored = response({ _rev: '2-a', items: ['orig'] })

  it('refuses a tombstone', async () => {
    expect(await callerRefusal(req, LEGACY, response({ _deleted: true }), stored))
      .toEqual({ status: 403, error: 'unstamped_record_delete' })
  })

  it('refuses stamping it with a createdBy', async () => {
    expect(await callerRefusal(req, LEGACY, response({ createdBy: 'user-B' }), stored))
      .toEqual({ status: 403, error: 'created_by_changed' })
  })

  it('admits a re-upload that leaves it unstamped', async () => {
    expect(await callerRefusal(req, LEGACY, response({ items: ['edited'] }), stored)).toBeNull()
  })

  it('admits a profile update (profiles carry no createdBy)', async () => {
    expect(await callerRefusal(req, LEGACY, profile({ items: ['new location'] }), profile({ _rev: '4-p' }))).toBeNull()
  })

  it('admits a new stamped record', async () => {
    expect(await callerRefusal(req, LEGACY, response({ _id: 'r-new', createdBy: 'user-B' }), null)).toBeNull()
  })
})
