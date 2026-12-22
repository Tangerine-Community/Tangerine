const { buildDesignDoc, installGuard, validateDocUpdateSource, DDOC_ID } = require('./validate-doc-update')

/**
 * The validator is stringified into a design document and executed by CouchDB, so we test the function
 * directly -- that is the same code path, minus the sandbox.
 */
const validate = validateDocUpdateSource()

const asDevice = { name: 'teacher-1', roles: ['tablet-user'] }
const asServer = { name: 'admin', roles: ['_admin'] }

const core = (over = {}) => Object.assign({
  _id: 'student-1', rosterOwned: true, form: { id: 'student-registration' }
}, over)

describe('roster guard validate_doc_update', () => {
  describe('from a device', () => {
    it('refuses a change to a roster-owned document', () => {
      expect(() => validate(core({ tampered: true }), core(), asDevice))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('cannot be changed on a device') }))
    })

    it('refuses deleting a roster-owned document', () => {
      expect(() => validate({ _id: 'student-1', _deleted: true }, core(), asDevice)).toThrow()
    })

    it('refuses inventing a roster-owned document', () => {
      expect(() => validate(core(), null, asDevice))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('Only the roster import') }))
    })

    it('allows a case, which teachers legitimately edit', () => {
      const kase = { _id: 'case-1', type: 'case', participants: [] }
      expect(() => validate(kase, kase, asDevice)).not.toThrow()
    })

    it('allows an annex, which teachers legitimately edit', () => {
      const annex = { _id: 'annex-1', annexOf: 'student-1', form: { id: 'student-annex' } }
      expect(() => validate({ ...annex, items: [{ inputs: [{ name: 'phone', value: '0700' }] }] }, annex, asDevice)).not.toThrow()
    })

    it('allows an ordinary response', () => {
      expect(() => validate({ _id: 'r1', type: 'attendance' }, null, asDevice)).not.toThrow()
    })

    it('refuses even when the device clears the flag on the way through', () => {
      // Dropping `rosterOwned` must not be a way to take ownership of a protected record.
      expect(() => validate({ _id: 'student-1', rosterOwned: false }, core(), asDevice)).toThrow()
    })
  })

  // Every group's PWA shares one browser origin, so a local account made by group B's app could log
  // into group A's app and push group B's records into group A (rig, 2026-11-05: a user-profile
  // stamped group-cbfc4f2c landed in group-08765ffc). CouchDB passes the database name as userCtx.db.
  describe('a record from another group', () => {
    const GROUP = 'group-aaaa'
    const inGroup = Object.assign({ db: GROUP }, asDevice)
    it('refuses a document stamped with a different group', () => {
      expect(() => validate({ _id: 'p1', groupId: 'group-bbbb', form: { id: 'user-profile' } }, null, inGroup))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('another group') }))
    })
    it('allows a document stamped with this group', () => {
      expect(() => validate({ _id: 'p1', groupId: GROUP }, null, inGroup)).not.toThrow()
    })
    it('allows a document with no group stamp', () => {
      expect(() => validate({ _id: 'p1' }, null, inGroup)).not.toThrow()
    })
    // Only a NEW profile is the leak. Records stamped with another group are also data carried over
    // from an old site or a copied group (310 on the rig); a tablet must still upload and edit those.
    it('allows a new response stamped with a different group', () => {
      expect(() => validate({ _id: 'r1', groupId: 'group-bbbb', form: { id: 'attendance' } }, null, inGroup)).not.toThrow()
    })
    it('allows updating a profile that is already stored with a different group', () => {
      const stored = { _id: 'p1', _rev: '1-a', groupId: 'group-bbbb', form: { id: 'user-profile' } }
      expect(() => validate(Object.assign({}, stored, { _rev: '2-b' }), stored, inGroup)).not.toThrow()
    })
    it('allows a new record with no form id stamped with a different group', () => {
      expect(() => validate({ _id: 'p2', groupId: 'group-bbbb' }, null, inGroup)).not.toThrow()
    })
    it('allows the server to write any stamp', () => {
      expect(() => validate({ _id: 'p1', groupId: 'group-bbbb' }, null, Object.assign({ db: GROUP }, asServer))).not.toThrow()
    })
  })

  describe('from the server', () => {
    it('allows creating a roster-owned document', () => {
      expect(() => validate(core(), null, asServer)).not.toThrow()
    })

    it('allows updating a roster-owned document', () => {
      expect(() => validate(core({ label: 'new' }), core(), asServer)).not.toThrow()
    })
  })

  describe('installGuard', () => {
    const fakeDb = (initial) => {
      let stored = initial
      return {
        get: async (id) => {
          if (id !== DDOC_ID || !stored) {
            const error = new Error('missing')
            error.status = 404
            throw error
          }
          return stored
        },
        put: async (doc) => { stored = Object.assign({}, doc, { _rev: '2-x' }); return { ok: true } },
        read: () => stored
      }
    }

    it('creates the design document when absent', async () => {
      const db = fakeDb(null)
      expect(await installGuard(db)).toBe('created')
      expect(db.read()._id).toBe(DDOC_ID)
      expect(typeof db.read().validate_doc_update).toBe('string')
    })

    it('is unchanged when already current', async () => {
      const db = fakeDb(Object.assign({ _rev: '1-a' }, buildDesignDoc()))
      expect(await installGuard(db)).toBe('unchanged')
    })

    it('heals a stale copy', async () => {
      const db = fakeDb({ _id: DDOC_ID, _rev: '1-a', validate_doc_update: 'function(){ /* old */ }' })
      expect(await installGuard(db)).toBe('updated')
      expect(db.read().validate_doc_update).toBe(buildDesignDoc().validate_doc_update)
    })

    it('propagates errors that are not 404', async () => {
      const db = { get: async () => { const e = new Error('boom'); e.status = 500; throw e } }
      await expect(installGuard(db)).rejects.toThrow('boom')
    })
  })
})

/**
 * Provenance enforcement: refuse minting (a document attributed to somebody else) and re-attribution
 * (changing an existing `createdBy`). Relaying is allowed: an update that leaves the stamp alone passes.
 */
describe('roster guard provenance enforcement', () => {
  const { CREATED_BY_ROLE_PREFIX, syncUserRoles } = require('./provenance.js')

  const ME = 'profile-me'
  const OTHER = 'profile-other'
  // A sync session that knows who is connecting: the improved path.
  const asMe = { name: 'syncUser-1', roles: syncUserRoles('group-abc', ME) }
  // A sync session that does not: the legacy device path, where no identity exists to check against.
  const asUnidentified = { name: 'syncUser-2', roles: syncUserRoles('group-abc') }

  const doc = (over = {}) => Object.assign({ _id: 'r1', collection: 'TangyFormResponse' }, over)

  describe('minting', () => {
    it("refuses a new document attributed to another user", () => {
      expect(() => validate(doc({ createdBy: OTHER }), null, asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('another user') }))
    })

    it('allows a new document attributed to the connecting user', () => {
      expect(() => validate(doc({ createdBy: ME }), null, asMe)).not.toThrow()
    })

    it('allows a new document with no stamp at all', () => {
      // Legacy and pre-improved records carry none, and the server backfills them later. Refusing
      // here would break every unstamped write the platform still legitimately makes.
      expect(() => validate(doc(), null, asMe)).not.toThrow()
    })
  })

  describe('re-attribution', () => {
    it('refuses changing an existing stamp to the connecting user', () => {
      expect(() => validate(doc({ createdBy: ME }), doc({ createdBy: OTHER }), asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('immutable') }))
    })

    it('refuses changing an existing stamp to a third party', () => {
      expect(() => validate(doc({ createdBy: 'profile-third' }), doc({ createdBy: OTHER }), asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('immutable') }))
    })

    it('refuses dropping an existing stamp', () => {
      // Clearing it would make the record unattributed, which the backfill would then re-stamp to
      // whoever asks next -- a slower route to the same theft.
      expect(() => validate(doc(), doc({ createdBy: OTHER }), asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('immutable') }))
    })

    it('allows an update that leaves the stamp alone, whoever pushes it', () => {
      // The relay case: a co-teacher legitimately pushes a record created by someone else.
      expect(() => validate(doc({ createdBy: OTHER, edited: true }), doc({ createdBy: OTHER }), asMe))
        .not.toThrow()
    })

    it('allows stamping a document that had none -- that is the backfill, not a theft', () => {
      expect(() => validate(doc({ createdBy: ME }), doc(), asMe)).not.toThrow()
    })

    it('refuses stamping an unstamped document as somebody else', () => {
      expect(() => validate(doc({ createdBy: OTHER }), doc(), asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('another user') }))
    })
  })

  describe('when the session carries no identity', () => {
    // The legacy device path mints a sync user with no profile id, because the sync unit there is
    // the DEVICE and no single user owns the session. Enforcement is impossible, so it must be
    // absent rather than guessed -- otherwise every legacy sync breaks.
    it('allows a mint attributed to anyone', () => {
      expect(() => validate(doc({ createdBy: OTHER }), null, asUnidentified)).not.toThrow()
    })

    it('allows a re-attribution', () => {
      expect(() => validate(doc({ createdBy: ME }), doc({ createdBy: OTHER }), asUnidentified)).not.toThrow()
    })
  })

  describe('the server itself', () => {
    it('may stamp on behalf of anyone -- the backfill and the roster import both do', () => {
      expect(() => validate(doc({ createdBy: OTHER }), null, asServer)).not.toThrow()
      expect(() => validate(doc({ createdBy: ME }), doc({ createdBy: OTHER }), asServer)).not.toThrow()
    })
  })

  describe('interaction with the roster rule', () => {
    it('still refuses a roster-owned change, whatever the provenance says', () => {
      expect(() => validate(core({ createdBy: ME }), core({ createdBy: ME }), asMe)).toThrow()
    })
  })

  // Owner, 2026-11-20: a tablet never pushes another user's profile. A co-edit by another teacher is
  // a different record stamped with that teacher's id, never a write to someone else's profile. Without
  // this, a trusted user could plant a profile for a new id carrying a trust stamp and a scope (rig, T2).
  describe("another user's profile", () => {
    const profile = (id, over = {}) => Object.assign({ _id: id, form: { id: 'user-profile' } }, over)

    it("refuses creating another user's profile", () => {
      expect(() => validate(profile(OTHER, { name: 'x' }), null, asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining("another user's profile") }))
    })

    it("refuses changing another user's profile", () => {
      expect(() => validate(profile(OTHER, { edited: true }), profile(OTHER), asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining("another user's profile") }))
    })

    it("refuses deleting another user's profile", () => {
      expect(() => validate({ _id: OTHER, _deleted: true }, profile(OTHER), asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining("another user's profile") }))
    })

    it("refuses an edit that drops the form id from another user's profile", () => {
      expect(() => validate({ _id: OTHER }, profile(OTHER), asMe))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining("another user's profile") }))
    })

    it('allows creating and changing your own profile', () => {
      expect(() => validate(profile(ME), null, asMe)).not.toThrow()
      expect(() => validate(profile(ME, { edited: true }), profile(ME), asMe)).not.toThrow()
    })

    it("allows relaying another user's ordinary record", () => {
      expect(() => validate(doc({ _id: 'r9', createdBy: OTHER, edited: true }), doc({ _id: 'r9', createdBy: OTHER }), asMe))
        .not.toThrow()
    })

    it('leaves the legacy path and the server alone', () => {
      expect(() => validate(profile(OTHER), null, asUnidentified)).not.toThrow()
      expect(() => validate(profile(OTHER), null, asServer)).not.toThrow()
    })
  })

  it('carries the role prefix the identity module builds', () => {
    expect(validateDocUpdateSource().toString()).toContain(CREATED_BY_ROLE_PREFIX)
  })
})

/**
 * A `registrationToken*` on a user-profile is minted auth material: no non-admin write may introduce or
 * change it (the server migration may; an unchanged relay is allowed).
 */
describe('roster guard: registrationToken on a profile (finding 124)', () => {
  const ME = 'profile-me'
  const { syncUserRoles } = require('./provenance.js')
  const asMe = { name: 'syncUser-1', roles: syncUserRoles('group-abc', ME) }
  const asUpload = { name: null, roles: [], db: 'group-abc' } // the site-wide upload token
  const asServer = { name: 'admin', roles: ['_admin'] }
  const profile = (over = {}) => Object.assign({ _id: ME, form: { id: 'user-profile' } }, over)
  const tokenMsg = expect.objectContaining({ forbidden: expect.stringContaining('registration token') })

  it('refuses a device planting a token on a NEW own profile', () => {
    expect(() => validate(profile({ registrationToken: 'SELFX' }), null, asMe)).toThrow(tokenMsg)
  })

  it('refuses the upload token planting a token on a new profile', () => {
    expect(() => validate(profile({ registrationToken: 'SELFX' }), null, asUpload)).toThrow(tokenMsg)
  })

  it('refuses introducing a token on an EXISTING own profile', () => {
    expect(() => validate(profile({ registrationToken: 'SELFX' }), profile(), asMe)).toThrow(tokenMsg)
  })

  it('refuses CHANGING an existing token value', () => {
    expect(() => validate(profile({ registrationToken: 'NEW' }), profile({ registrationToken: 'OLD' }), asMe)).toThrow(tokenMsg)
  })

  it('refuses introducing an ancillary token field', () => {
    expect(() => validate(profile({ registrationTokenRevoked: true }), profile(), asMe)).toThrow(tokenMsg)
  })

  it('allows a profile write that does not touch any token field', () => {
    expect(() => validate(profile({ edited: true }), profile(), asMe)).not.toThrow()
  })

  it('allows an UNCHANGED token relay (un-migrated group safety)', () => {
    expect(() => validate(profile({ registrationToken: 'OLD', edited: true }), profile({ registrationToken: 'OLD' }), asMe)).not.toThrow()
  })

  it('refuses token fields on ANY document, not only one that names the profile form (ADR-125 D3)', () => {
    // A doc planted at a profile id that does not exist yet, with no `form`, slipped past the old
    // `form.id === 'user-profile'` condition.
    const r = { _id: 'r1', collection: 'TangyFormResponse', form: { id: 'attendance' }, registrationToken: 'X' }
    expect(() => validate(r, null, asMe)).toThrow(tokenMsg)
    expect(() => validate({ _id: 'profile-not-yet', registrationToken: 'X' }, null, asUpload)).toThrow(tokenMsg)
  })

  it('allows a profile save that drops a legacy token field (a form-state rebuild)', () => {
    expect(() => validate(profile({ edited: true }), profile({ registrationToken: 'OLD' }), asMe)).not.toThrow()
  })

  it('allows deleting own profile that still carries a token', () => {
    expect(() => validate({ _id: ME, _deleted: true }, profile({ registrationToken: 'OLD' }), asMe)).not.toThrow()
  })

  it('allows the server (migration) to write the token', () => {
    expect(() => validate(profile({ registrationToken: 'X' }), profile(), asServer)).not.toThrow()
  })
})

/**
 * Protected roster flags (`rosterTeacher`, `rosterStudentCore`, `rosterClass`, `rosterServiceAccount`): a non-admin
 * write may not add or change a defined value on any document; an unchanged relay, dropping the field and deleting stay allowed.
 */
describe('roster guard: protected fields (ADR-125 D3, audit run-5 #7)', () => {
  const ME = 'profile-me'
  const { syncUserRoles } = require('./provenance.js')
  const asMe = { name: 'syncUser-1', roles: syncUserRoles('group-abc', ME) }
  const asUnidentified = { name: 'syncUser-2', roles: syncUserRoles('group-abc') }
  const asUpload = { name: null, roles: [], db: 'group-abc' }
  const asServer = { name: 'admin', roles: ['_admin'] }
  const profile = (over = {}) => Object.assign({ _id: ME, form: { id: 'user-profile' }, createdBy: ME }, over)
  const refused = (field) => expect.objectContaining({ forbidden: expect.stringContaining(field) })

  it.each([
    ['sisId', 'T-0001'],
    ['rosterTeacher', true],
    ['rosterStudentCore', true],
    ['rosterClass', true],
    ['rosterServiceAccount', true],
    ['annexOf', 'core-of-another-child'],
    ['syncTrustState', 'trusted']
  ])('refuses a device adding %s', (field, value) => {
    expect(() => validate(profile({ [field]: value }), null, asMe)).toThrow(refused(field))
    expect(() => validate(profile({ [field]: value }), profile(), asMe)).toThrow(refused(field))
    expect(() => validate(profile({ [field]: value }), null, asUpload)).toThrow(refused(field))
    expect(() => validate(profile({ [field]: value }), profile(), asUnidentified)).toThrow(refused(field))
  })

  it('refuses a device changing sisId', () => {
    expect(() => validate(profile({ sisId: 'T-0002' }), profile({ sisId: 'T-0001' }), asMe)).toThrow(refused('sisId'))
  })

  it('refuses a device-made student core that is not roster-owned', () => {
    const c = { _id: 'core-x', form: { id: 'student-registration' }, rosterStudentCore: true, sisId: 'S-1' }
    expect(() => validate(c, null, asUpload)).toThrow(expect.objectContaining({ forbidden: expect.any(String) }))
  })

  it('admits an unchanged relay of an adopted teacher profile with an edited name', () => {
    const adopted = profile({ sisId: 'T-0001', rosterTeacher: true })
    expect(() => validate({ ...adopted, name: 'New name' }, adopted, asMe)).not.toThrow()
  })

  it('admits a profile save that drops the fields', () => {
    expect(() => validate(profile({ name: 'x' }), profile({ sisId: 'T-0001', rosterTeacher: true }), asMe)).not.toThrow()
  })

  it('admits deleting a document that carries the fields', () => {
    // A tombstone carries the stamp (the provenance rule refuses clearing it).
    expect(() => validate({ _id: ME, _deleted: true, createdBy: ME }, profile({ sisId: 'T-0001' }), asMe)).not.toThrow()
  })

  it('admits the server (the import) setting them', () => {
    expect(() => validate(profile({ sisId: 'T-0001', rosterTeacher: true }), profile(), asServer)).not.toThrow()
  })

  it('admits a normal response with none of the fields', () => {
    expect(() => validate({ _id: 'r1', collection: 'TangyFormResponse', form: { id: 'attendance' } }, null, asUpload)).not.toThrow()
  })
})
