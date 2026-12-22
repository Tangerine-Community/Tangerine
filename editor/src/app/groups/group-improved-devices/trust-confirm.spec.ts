import { unconfirmedLabelFor, trustConfirmText, approvalSummary, approvalRequest, bulkApprovalRequest } from './trust-confirm'

describe('trustConfirmText', () => {
  it('asks before locking a user', () => {
    expect(trustConfirmText('locked', 'trusted')).toBe('Are you sure you want to temporarily lock this user on all devices?')
  })

  it('asks before blocking a user', () => {
    expect(trustConfirmText('blocked', 'trusted')).toBe('Are you sure you want to permanently remove this user from all devices and wipe their data?')
  })

  it('asks before unlocking a locked or blocked user', () => {
    const unlock = 'Are you sure you want to unlock this person on all devices?'
    expect(trustConfirmText('trusted', 'locked')).toBe(unlock)
    expect(trustConfirmText('trusted', 'blocked')).toBe(unlock)
  })

  it('asks before confirming an upload-only or new user, naming what it turns on', () => {
    const confirm = 'Are you sure you want to confirm this user and make them a trusted account? Trusted accounts can download data, as shown below.'
    expect(trustConfirmText('trusted', 'unconfirmed')).toBe(confirm)
    expect(trustConfirmText('trusted', undefined)).toBe(confirm)
  })

  it('asks before revoking: closed group, nothing syncs until Confirm', () => {
    expect(trustConfirmText('unconfirmed', 'trusted')).toBe('Are you sure you want to revoke this user? Nothing uploads or downloads until you confirm them again. Their records stay on the tablet.')
  })

  it('asks before revoking: open group, signing in again on the tablet turns upload back on', () => {
    expect(trustConfirmText('unconfirmed', 'trusted', true)).toBe('Are you sure you want to revoke this user? Uploads and downloads stop. In an open group, they can upload again if they use "Sign in on this device" on the tablet. Their records stay on the tablet.')
    expect(approvalRequest('unconfirmed', 'trusted', 'Amina', [], true).message).toBe('Are you sure you want to revoke this user? Uploads and downloads stop. In an open group, they can upload again if they use "Sign in on this device" on the tablet. Their records stay on the tablet.')
  })
})

describe('approvalSummary (ADR-125 D1: the approve popup)', () => {
  const school = (value: string, label?: string, direction = 'both') =>
    ({ path: [{ level: 'District', value: 'd1' }, { level: 'School', value, label }], direction })

  it('lists each location by its focused (last) level, label first, id when there is no label', () => {
    const s = approvalSummary('Amina', [school('s1', 'Hill School'), school('s2')])
    expect(s.locations).toEqual(['School: Hill School', 'School: s2'])
  })

  it('warns, naming the user and the locations, when the scope downloads', () => {
    const s = approvalSummary('Amina', [school('s1', 'Hill School'), school('s2', 'Lake School')])
    expect(s.warning).toBe('Approving lets Amina download all records at Hill School, Lake School and every level below.')
  })

  it('a user with no name or username is "this user", never "null" or "undefined"', () => {
    for (const missing of [null, undefined, '', 'null', 'undefined']) {
      expect(approvalSummary(missing as any, [school('s1', 'Hill School')]).warning)
        .toBe('Approving lets this user download all records at Hill School and every level below.')
    }
  })

  it('says own records only when every entry is upload-only (own-records or upload posture)', () => {
    expect(approvalSummary('Amina', [school('s1', 'Hill School', 'up')]).warning)
      .toBe("Approving lets Amina download only their own records, never other people's.")
  })

  it('says own records only when there is no scope', () => {
    const s = approvalSummary('Amina', [])
    expect(s.locations).toEqual([])
    expect(s.warning).toBe("Approving lets Amina download only their own records, never other people's.")
  })

  it('treats down as downloading too', () => {
    expect(approvalSummary('Amina', [school('s1', 'Hill School', 'down')]).warning).not.toBeNull()
  })
})

describe('approvalRequest (ADR-125 D1: what Confirm asks and what it sends)', () => {
  const scope = [{ path: [{ level: 'School', value: 's1', label: 'Hill School' }], direction: 'both' }]
  const confirmText = trustConfirmText('trusted', 'unconfirmed')

  it('an approval lists the locations, warns, and sends exactly the scope shown', () => {
    const r = approvalRequest('trusted', 'unconfirmed', 'Amina', scope)
    expect(r.message).toBe(`${confirmText}\n\nLocations:\nSchool: Hill School\n\nApproving lets Amina download all records at Hill School and every level below.`)
    expect(r.syncScope).toBe(scope)
  })

  it('an approval with no scope sends an empty scope (approved: no locations) and lists none', () => {
    const r = approvalRequest('trusted', undefined, 'Amina', undefined)
    expect(r.message).toBe(`${confirmText}\n\nApproving lets Amina download only their own records, never other people's.`)
    expect(r.syncScope).toEqual([])
  })

  it('an upload-only location is listed as upload only, never as what they download', () => {
    const up = [{ path: [{ level: 'School', value: 's1', label: 'Hill School' }], direction: 'up' }]
    const r = approvalRequest('trusted', 'unconfirmed', 'Amina', up)
    expect(r.message).toBe(`${confirmText}\n\nLocations (upload only):\nSchool: Hill School\n\nApproving lets Amina download only their own records, never other people's.`)
    expect(r.syncScope).toBe(up)
  })

  it('an unlock is not an approval: it sends no scope, so the stored one stands', () => {
    const r = approvalRequest('trusted', 'locked', 'Amina', scope)
    expect(r.message).toBe(trustConfirmText('trusted', 'locked'))
    expect(r.syncScope).toBeUndefined()
  })

  it('a lock or block sends no scope', () => {
    expect(approvalRequest('locked', 'trusted', 'Amina', scope).syncScope).toBeUndefined()
    expect(approvalRequest('blocked', 'trusted', 'Amina', scope).syncScope).toBeUndefined()
  })
})

describe('bulkApprovalRequest (a trust change on several users at once)', () => {
  const school = [{ path: [{ level: 'school', value: 's1', label: 'School 1' }], direction: 'both' as const }]
  const unlockText = 'Are you sure you want to unlock this person on all devices?'
  const confirmText = "Are you sure you want to confirm this user and make them a trusted account? Trusted accounts can download data, as shown below."

  it('unlocking only locked or blocked users asks the unlock question and sends no scope', () => {
    const r = bulkApprovalRequest('trusted', [
      { previous: 'locked', name: 'a', syncScope: school },
      { previous: 'blocked', name: 'b', syncScope: school }
    ])
    expect(r.message).toBe(unlockText)
    expect(r.scopes).toEqual([undefined, undefined])
  })

  it('a mixed selection asks both questions and sends each approved user the scope it warns about', () => {
    const r = bulkApprovalRequest('trusted', [
      { previous: 'locked', name: 'a', syncScope: school },
      { previous: 'unconfirmed', name: 'b', syncScope: school }
    ])
    expect(r.message).toContain(unlockText)
    expect(r.message).toContain(confirmText)
    expect(r.message).toContain('Approving lets b download all records at School 1 and every level below.')
    expect(r.message).not.toContain('Approving lets a')
    expect(r.scopes).toEqual([undefined, school])
  })

  it('ADMIT: approving new users sends each their own scope, an empty one when they have none', () => {
    const r = bulkApprovalRequest('trusted', [
      { previous: 'unconfirmed', name: 'a', syncScope: school },
      { previous: undefined, name: 'b', syncScope: undefined }
    ])
    expect(r.message.startsWith(confirmText)).toBe(true)
    expect(r.message).toContain("Approving lets b download only their own records, never other people's.")
    expect(r.scopes).toEqual([school, []])
  })

  it('a bulk lock asks the lock question once and sends no scope', () => {
    const r = bulkApprovalRequest('locked', [
      { previous: 'trusted', name: 'a', syncScope: school },
      { previous: 'unconfirmed', name: 'b', syncScope: school }
    ])
    expect(r.message).toBe('Are you sure you want to temporarily lock this user on all devices?')
    expect(r.scopes).toEqual([undefined, undefined])
  })
})

describe('unconfirmedLabelFor', () => {
  it('open group: an unconfirmed user uploads', () => {
    expect(unconfirmedLabelFor(true)).toBe('Not confirmed — upload only')
  })

  it('closed group: nothing uploads or downloads until Confirm', () => {
    expect(unconfirmedLabelFor(false)).toBe('Not confirmed — no upload or download')
  })
})
