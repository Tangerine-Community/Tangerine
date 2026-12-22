const { tokenMayWrite } = require('./upload-token-scope.js')

const GROUP = 'group-abc'
const response = (over = {}) => Object.assign({ _id: 'r1', collection: 'TangyFormResponse', form: { id: 'attendance' } }, over)
const profile = (over = {}) => Object.assign({ _id: 'p1', collection: 'TangyFormResponse', form: { id: 'user-profile' } }, over)

describe('upload token scope', () => {
  it('admits an ordinary form response', () => {
    expect(tokenMayWrite(response(), null, GROUP)).toBe(true)
  })

  it('admits a profile that carries no registration token', () => {
    expect(tokenMayWrite(profile(), null, GROUP)).toBe(true)
  })

  // Finding 124: the site-wide upload token must not be a door to plant minted auth material on a
  // profile. The guard is shared with the CouchDB roster-guard; this proves it bites at the Node door.
  it('refuses planting a registrationToken on a new profile', () => {
    expect(tokenMayWrite(profile({ registrationToken: 'SELFX' }), null, GROUP)).toBe(false)
  })

  it('refuses introducing a registrationToken on an existing profile', () => {
    expect(tokenMayWrite(profile({ registrationToken: 'SELFX' }), profile(), GROUP)).toBe(false)
  })

  it('refuses a server-owned id', () => {
    expect(tokenMayWrite(response({ _id: 'module-registry' }), null, GROUP)).toBe(false)
  })

  it('refuses a non-form-response document', () => {
    expect(tokenMayWrite({ _id: 'x', collection: 'other' }, null, GROUP)).toBe(false)
  })

  // Audit run-5 #10: the token is no user, so it cannot prove it owns a stored record. It may relay a
  // record unchanged in its stamp (what a tablet re-upload is), never re-attribute or delete one.
  describe('an existing record stamped createdBy', () => {
    const stored = response({ createdBy: 'user-A', _rev: '3-a' })

    it('admits a re-upload that keeps the stamp', () => {
      expect(tokenMayWrite(response({ createdBy: 'user-A', items: [1] }), stored, GROUP)).toBe(true)
    })

    it('admits a new record stamped with any user', () => {
      expect(tokenMayWrite(response({ _id: 'r-new', createdBy: 'user-B' }), null, GROUP)).toBe(true)
    })

    it('refuses changing the stamp', () => {
      expect(tokenMayWrite(response({ createdBy: 'user-B' }), stored, GROUP)).toBe(false)
    })

    it('refuses clearing the stamp', () => {
      expect(tokenMayWrite(response(), stored, GROUP)).toBe(false)
    })

    it('refuses a tombstone, even one that keeps the stamp', () => {
      expect(tokenMayWrite(response({ createdBy: 'user-A', _deleted: true }), stored, GROUP)).toBe(false)
    })

    it('refuses a different form.id than the stored record', () => {
      expect(tokenMayWrite(response({ createdBy: 'user-A', form: { id: 'user-profile' } }), stored, GROUP)).toBe(false)
    })

    it('refuses overwriting a stored document that has no form.id', () => {
      expect(tokenMayWrite(response({ createdBy: 'user-A' }), { _id: 'r1', createdBy: 'user-A', _rev: '1-z' }, GROUP)).toBe(false)
    })

    it('refuses changing the stamp on another user\'s profile', () => {
      expect(tokenMayWrite(profile({ createdBy: 'p2' }), profile({ createdBy: 'p1' }), GROUP)).toBe(false)
    })
  })
})
