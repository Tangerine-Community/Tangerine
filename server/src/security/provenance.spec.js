/**
 * `createdBy` is written only by the collecting device; the server cannot write it on the push path but can refuse.
 * The sync session's CouchDB user carries the profile id in its roles for `validate_doc_update`.
 * This module is the identity half: how the role is built and read back.
 */
const {
  CREATED_BY_ROLE_PREFIX,
  syncUserRoles,
  createdByFromRoles
} = require('./provenance.js')

describe('syncUserRoles', () => {
  it('always grants the group sync role, so the legacy device path is unchanged', () => {
    expect(syncUserRoles('group-abc')).toEqual(['sync-group-abc'])
    expect(syncUserRoles('group-abc', null)).toEqual(['sync-group-abc'])
    expect(syncUserRoles('group-abc', '')).toEqual(['sync-group-abc'])
  })

  it('adds the provenance role when the session knows which user is connecting', () => {
    expect(syncUserRoles('group-abc', 'profile-1'))
      .toEqual(['sync-group-abc', 'createdBy-profile-1'])
  })

  it('keeps the group role first, because that is the one _security grants membership on', () => {
    expect(syncUserRoles('group-abc', 'profile-1')[0]).toBe('sync-group-abc')
  })
})

describe('createdByFromRoles', () => {
  it('reads the profile id back out', () => {
    expect(createdByFromRoles(['sync-group-abc', 'createdBy-profile-1'])).toBe('profile-1')
  })

  it('is null when no identity was carried -- the legacy device path', () => {
    expect(createdByFromRoles(['sync-group-abc'])).toBe(null)
    expect(createdByFromRoles([])).toBe(null)
    expect(createdByFromRoles(undefined)).toBe(null)
  })

  it('is a round trip with syncUserRoles for any profile id', () => {
    for (const id of ['p1', 'a-b-c-d', '1234567890', 'profile_x']) {
      expect(createdByFromRoles(syncUserRoles('g', id))).toBe(id)
    }
  })

  it('does not mistake the group role for an identity', () => {
    expect(createdByFromRoles(['sync-createdBy-group'])).toBe(null)
  })
})

describe('the prefix the validator inlines', () => {
  // The validator is stringified into a design document and runs inside CouchDB's sandbox, so it
  // cannot require this module -- it has to inline the literal. If the two ever drift, the guard
  // silently stops recognising any identity and every write becomes unenforced. Assert they agree.
  const { validateDocUpdateSource } = require('./validate-doc-update.js')

  it('appears verbatim in the validator source', () => {
    expect(validateDocUpdateSource().toString()).toContain(CREATED_BY_ROLE_PREFIX)
  })
})
