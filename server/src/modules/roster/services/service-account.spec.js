const {
  SERVICE_ACCOUNT_ID,
  buildServiceAccountProfile,
  ensureServiceAccount,
  requireServiceAccountId
} = require('./service-account')

const GROUP = 'group-test'

const fakeDb = (initial) => {
  let stored = initial
  return {
    get: async (id) => {
      if (id !== SERVICE_ACCOUNT_ID || !stored) {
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

describe('roster-import service account', () => {
  describe('the document', () => {
    const doc = buildServiceAccountProfile(GROUP, 1700000000000)

    it('is a user-profile response, so the existing joins and views see it', () => {
      expect(doc.form.id).toBe('user-profile')
      expect(doc.collection).toBe('TangyFormResponse')
      expect(doc.type).toBe('response')
      expect(Array.isArray(doc.items[0].inputs)).toBe(true)
    })

    it('has the fixed readable id, not a uuid', () => {
      expect(doc._id).toBe(SERVICE_ACCOUNT_ID)
    })

    it('cannot collide with a teacher short code -- its tail is not hexadecimal', () => {
      // The short-code views key on the last 6 characters of a profile _id. A uuid can only ever
      // produce hex and dashes, so a non-hex tail is a guarantee rather than a probability.
      expect(doc._id.slice(-6)).not.toMatch(/^[0-9a-f-]+$/)
    })

    it('is behind the write guard and flagged as a service account', () => {
      expect(doc.rosterOwned).toBe(true)
      expect(doc.rosterServiceAccount).toBe(true)
    })

    it('attributes itself, so no record points at an unresolvable author', () => {
      expect(doc.createdBy).toBe(SERVICE_ACCOUNT_ID)
    })

    it('carries no credential of any kind -- it is an identity, not a login', () => {
      const serialized = JSON.stringify(doc)
      expect(serialized).not.toMatch(/password/i)
      expect(serialized).not.toMatch(/mustChangePassword/)
      expect(doc.hash).toBeUndefined()
    })
  })

  describe('ensureServiceAccount', () => {
    it('creates the profile when absent', async () => {
      const db = fakeDb(null)
      expect(await ensureServiceAccount(db, GROUP)).toMatchObject({ _id: SERVICE_ACCOUNT_ID, outcome: 'created' })
      expect(db.read().rosterServiceAccount).toBe(true)
    })

    it('is unchanged on a second call -- safe from a hook, a route and an upgrade', async () => {
      const db = fakeDb(null)
      await ensureServiceAccount(db, GROUP)
      const revAfterCreate = db.read()._rev
      expect(await ensureServiceAccount(db, GROUP)).toMatchObject({ outcome: 'unchanged' })
      // No needless write: live records name this document as their author.
      expect(db.read()._rev).toBe(revAfterCreate)
    })

    it('heals a copy missing the guard flag, without discarding other fields', async () => {
      const db = fakeDb({
        _id: SERVICE_ACCOUNT_ID, _rev: '1-a', groupId: GROUP, form: { id: 'user-profile' },
        createdBy: SERVICE_ACCOUNT_ID, rosterServiceAccount: true,
        items: [{ inputs: [{ name: 'name', value: 'Corrected by an operator' }] }]
      })
      const result = await ensureServiceAccount(db, GROUP)
      expect(result).toMatchObject({ outcome: 'updated', healed: ['rosterOwned'] })
      expect(db.read().rosterOwned).toBe(true)
      expect(db.read().items[0].inputs[0].value).toBe('Corrected by an operator')
    })

    it('does not report `updated` merely because time has passed', async () => {
      const db = fakeDb(Object.assign({ _rev: '1-a' }, buildServiceAccountProfile(GROUP, 1)))
      expect(await ensureServiceAccount(db, GROUP)).toMatchObject({ outcome: 'unchanged' })
    })

    it('propagates errors that are not 404 rather than creating a duplicate', async () => {
      const db = { get: async () => { const e = new Error('boom'); e.status = 500; throw e } }
      await expect(ensureServiceAccount(db, GROUP)).rejects.toThrow('boom')
    })
  })

  describe('requireServiceAccountId', () => {
    it('returns the id when the profile exists', async () => {
      const db = fakeDb(null)
      await ensureServiceAccount(db, GROUP)
      expect(await requireServiceAccountId(db)).toBe(SERVICE_ACCOUNT_ID)
    })

    it('refuses to let an import proceed unattributed', async () => {
      await expect(requireServiceAccountId(fakeDb(null))).rejects.toThrow(/no roster-import service account/)
    })

    it('propagates other errors', async () => {
      const db = { get: async () => { const e = new Error('boom'); e.status = 500; throw e } }
      await expect(requireServiceAccountId(db)).rejects.toThrow('boom')
    })
  })
})
