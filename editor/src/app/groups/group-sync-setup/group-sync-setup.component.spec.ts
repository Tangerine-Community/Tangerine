import { Component, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { GroupSyncSetupComponent, codeCsvText } from './group-sync-setup.component'

/**
 * Sync Setup: what an administrator may do to a group's sync posture and personal QR codes.
 * Constructed directly, not through TestBed: only pure decision logic is asserted; the DOM-facing
 * QR renderers are covered through `claimQrPayload`.
 */
function makeComponent(groupId = 'group-1'): any {
  const route: any = { snapshot: { params: { groupId } } }
  const groupsService: any = { getSyncSettings: async () => ({}), updateSyncSettings: async () => {} }
  const errorHandler: any = { handleError: () => {} }
  const sanitizer: any = { bypassSecurityTrustHtml: (html: string) => html }
  const http: any = { get: () => {}, post: () => {} }
  const component = new GroupSyncSetupComponent(route, groupsService, errorHandler, sanitizer, http)
  component.groupId = groupId
  return component
}

/** A row as `GET /registration-codes` returns it. */
function codeUser(userProfileId: string, codeState: string, extra: any = {}) {
  return Object.assign({ userProfileId, name: userProfileId, codeState, duplicateClaimValue: false }, extra)
}

describe('GroupSyncSetupComponent — the one-way latch', () => {
  it('refuses to re-offer As-is once improved has been saved (D45)', () => {
    const component = makeComponent()
    component.initialMode = 'improved'

    expect(component.isLatched).toBe(true)
  })

  it('requires an explicit confirmation for the irreversible first flip', () => {
    const component = makeComponent()
    component.initialMode = 'legacy'
    component.config.mode = 'improved'

    expect(component.isFlippingToImproved).toBe(true)
    expect(component.canSave).toBe(false)

    component.confirmIrreversible = true
    expect(component.canSave).toBe(true)
  })

  it('does not demand a confirmation for an ordinary save of an already-improved group', () => {
    const component = makeComponent()
    component.initialMode = 'improved'
    component.config.mode = 'improved'

    expect(component.isFlippingToImproved).toBe(false)
    expect(component.canSave).toBe(true)
  })

  it('cannot be saved twice at once', () => {
    const component = makeComponent()
    component.saving = true

    expect(component.canSave).toBe(false)
  })
})

describe('GroupSyncSetupComponent — sync posture', () => {
  it('reads one-way as upload regardless of direction', () => {
    const component = makeComponent()
    component.config.syncLevel = '1-way'
    component.config.defaultDirection = 'both'

    expect(component.syncPosture).toBe('upload')
  })

  it('separates own-records-only from full two-way by direction alone', () => {
    const component = makeComponent()
    component.config.syncLevel = '2-way'

    component.config.defaultDirection = 'up'
    expect(component.syncPosture).toBe('own')

    component.config.defaultDirection = 'both'
    expect(component.syncPosture).toBe('full')
  })

  it('round-trips every posture it can report', () => {
    const component = makeComponent()
    for (const posture of ['upload', 'own', 'full']) {
      component.syncPosture = posture
      expect(component.syncPosture).toBe(posture)
    }
  })
})

describe('GroupSyncSetupComponent — Open or Closed registration', () => {
  function withStubs() {
    const component = makeComponent()
    component.renderEntryCodeQr = () => {}
    return component
  }

  it('Open turns sync by location into own records and keeps every code', () => {
    const component = withStubs()
    component.config = { ...component.config, registrationMode: 'closed', syncLevel: '2-way', defaultDirection: 'both',
      entryCode: 'ABC123', reusableEntryCode: true, registrationClaimField: 'phone' }

    component.setRegistrationMode('open')

    expect(component.isOpen).toBe(true)
    expect(component.syncPosture).toBe('own')
    expect(component.config.entryCode).toBe('ABC123')
    expect(component.config.reusableEntryCode).toBe(true)
    expect(component.config.registrationClaimField).toBe('phone')
  })

  it('Open keeps upload-only and own records as the admin picked them', () => {
    const component = withStubs()
    component.syncPosture = 'upload'
    component.setRegistrationMode('open')
    expect(component.syncPosture).toBe('upload')

    component.syncPosture = 'own'
    component.setRegistrationMode('open')
    expect(component.syncPosture).toBe('own')
  })

  it('Closed mints no code', () => {
    const component = withStubs()
    component.config = { ...component.config, registrationMode: 'open', entryCode: '' }

    component.setRegistrationMode('closed')

    expect(component.isOpen).toBe(false)
    expect(component.config.registrationMode).toBe('closed')
    expect(component.config.entryCode).toBe('')
  })

  it('Closed keeps the sync direction the admin picks', () => {
    const component = withStubs()
    component.setRegistrationMode('closed')
    component.syncPosture = 'full'

    expect(component.syncPosture).toBe('full')
  })

  it('shows a saved Open + by-location group as Open + own records', async () => {
    const component = makeComponent()
    component.groupsService.getSyncSettings = async () => ({ mode: 'improved', registrationMode: 'open', syncLevel: '2-way', defaultDirection: 'both' })
    await component.ngOnInit()

    expect(component.isOpen).toBe(true)
    expect(component.syncPosture).toBe('own')
  })

  it('loads an Open group that has a generic code as Open, own records, and keeps the code', async () => {
    const component = makeComponent()
    component.groupsService.getSyncSettings = async () => ({ mode: 'improved', registrationMode: 'open', syncLevel: '2-way',
      defaultDirection: 'up', reusableEntryCode: true, entryCode: 'SCHOOL26' })
    await component.ngOnInit()

    expect(component.isOpen).toBe(true)
    expect(component.config.entryCode).toBe('SCHOOL26')
    expect(component.syncPosture).toBe('own')
  })

  it('loads an Open group that has a claim field as Open and keeps the field', async () => {
    const component = makeComponent()
    component.groupsService.getSyncSettings = async () => ({ mode: 'improved', registrationMode: 'open', syncLevel: '1-way',
      registrationClaimField: 'phone' })
    await component.ngOnInit()

    expect(component.isOpen).toBe(true)
    expect(component.config.registrationClaimField).toBe('phone')
  })

  it('treats saved settings with no registration mode as Closed', async () => {
    const component = makeComponent()
    component.groupsService.getSyncSettings = async () => ({ mode: 'improved', syncLevel: '2-way', defaultDirection: 'up' })
    await component.ngOnInit()

    expect(component.isOpen).toBe(false)
    expect(component.syncPosture).toBe('own')
  })

  it('does not show a saved code that is switched off as the generic QR', async () => {
    const component = makeComponent()
    component.groupsService.getSyncSettings = async () => ({ mode: 'improved', registrationMode: 'closed',
      reusableEntryCode: false, entryCode: 'KZ5KRHM2', registrationClaimField: 'phone' })
    await component.ngOnInit()

    expect(component.config.entryCode).toBe('')
    expect(component.entryCodeQr).toBeNull()
  })

  it('typing a code turns the generic code on, and clearing it turns it off', () => {
    const component = withStubs()
    component.setRegistrationMode('closed')

    component.onEntryCodeChange('ABC123')
    expect(component.config.reusableEntryCode).toBe(true)

    component.onEntryCodeChange('  ')
    expect(component.config.reusableEntryCode).toBe(false)
  })

  it('generating a code turns the generic code on', () => {
    const component = withStubs()
    component.setRegistrationMode('closed')
    component.generateEntryCode()

    expect(component.config.reusableEntryCode).toBe(true)
  })

  it('never writes a trust default: only a personal code trusts', () => {
    for (const mode of ['open', 'closed']) {
      const component = withStubs()
      component.config.defaultTrust = 'pending'
      component.setRegistrationMode(mode)
      expect(component.config.defaultTrust).withContext(mode).toBe('pending')
    }
  })
})

describe('GroupSyncSetupComponent — the entry code', () => {
  it('draws from an alphabet with no glyph that can be misread off paper', () => {
    const component = makeComponent()
    for (let attempt = 0; attempt < 50; attempt++) {
      component.generateEntryCode()
      expect(component.config.entryCode).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/)
    }
  })

  it('renders nothing at all when there is no code', () => {
    const component = makeComponent()
    component.config.entryCode = ''
    component.renderEntryCodeQr()

    expect(component.entryCodeQr).toBeNull()
  })
})

describe('GroupSyncSetupComponent — the personal QR payload', () => {
  it('is the shape the registration wizard enters claim mode on', () => {
    // NOT FREE TO CHOOSE. The wizard parses a scan as JSON and enters claim mode only on
    // `parsed.claim` (self-registration.component.ts:275-277). Any other shape falls through to the
    // generic group entry-code door, which is a different door and refuses a personal code.
    const component = makeComponent('group-abc')

    const parsed = JSON.parse(component.claimQrPayload('BCDF2345'))

    expect(parsed.claim).toBe('BCDF2345')
    expect(parsed.g).toBe('group-abc')
  })
})

describe('GroupSyncSetupComponent — who an issuing round will touch', () => {
  const listing = {
    claimField: 'teacher_no',
    users: [
      codeUser('never', 'none'),
      codeUser('live', 'issued'),
      codeUser('spent', 'used'),
      codeUser('killed', 'revoked')
    ]
  }

  it('reaches only people who were never issued one, by default', () => {
    const component = makeComponent()
    component.codes = listing

    expect(component.codeTargetCount).toBe(1)
  })

  it('adds live and revoked codes when replacing, but never a used one', () => {
    // THE POINT OF TWO SEPARATE KEYS. Rotating a spent code hands its owner a working way onto a
    // second device; an operator replacing a mislaid stack of slips must not grant that to everybody.
    const component = makeComponent()
    component.codes = listing
    component.reissueMode = true

    expect(component.codeTargetCount).toBe(3)
  })

  it('reaches a used code only when re-opening is asked for by name', () => {
    const component = makeComponent()
    component.codes = listing
    component.reopenUsed = true

    expect(component.codeTargetCount).toBe(2)
  })

  it('reaches everyone with both keys turned', () => {
    const component = makeComponent()
    component.codes = listing
    component.reissueMode = true
    component.reopenUsed = true

    expect(component.codeTargetCount).toBe(4)
  })

  it('promises nothing before the listing has been read', () => {
    const component = makeComponent()

    expect(component.codeTargetCount).toBe(0)
  })
})

describe('GroupSyncSetupComponent — reading the list', () => {
  const listing = {
    claimField: 'teacher_no',
    users: [
      codeUser('p1', 'none', { name: 'Asha', place: 'Ambasha', claimValue: '990001' }),
      codeUser('p2', 'issued', { name: 'Bakari', place: 'Bopwe', claimValue: '990002' }),
      codeUser('p3', 'used', { name: 'Chausiku', place: 'Ambasha', claimValue: '990003', duplicateClaimValue: true }),
      codeUser('p4', 'revoked', { name: 'Daudi', place: 'Bopwe', claimValue: '990003', duplicateClaimValue: true })
    ]
  }

  it('counts each state, and duplicates as their own tab', () => {
    const component = makeComponent()
    component.codes = listing

    expect(component.codeStateCount('all')).toBe(4)
    expect(component.codeStateCount('none')).toBe(1)
    expect(component.codeStateCount('issued')).toBe(1)
    expect(component.codeStateCount('used')).toBe(1)
    expect(component.codeStateCount('revoked')).toBe(1)
    expect(component.codeStateCount('duplicate')).toBe(2)
  })

  it('narrows to one state, and to the duplicates, on request', () => {
    const component = makeComponent()
    component.codes = listing

    component.setCodeState('used')
    expect(component.filteredCodeUsers.map(u => u.name)).toEqual(['Chausiku'])

    component.setCodeState('duplicate')
    expect(component.filteredCodeUsers.map(u => u.name)).toEqual(['Chausiku', 'Daudi'])
  })

  it('combines the state tab with the text filter rather than replacing it', () => {
    const component = makeComponent()
    component.codes = listing
    component.setCodeState('duplicate')
    component.setCodeFilter('bopwe')

    expect(component.filteredCodeUsers.map(u => u.name)).toEqual(['Daudi'])
  })

  it('matches the text filter on name, value or place, ignoring case', () => {
    const component = makeComponent()
    component.codes = listing

    component.setCodeFilter('990002')
    expect(component.filteredCodeUsers.map(u => u.name)).toEqual(['Bakari'])

    component.setCodeFilter('AMBASHA')
    expect(component.filteredCodeUsers.map(u => u.name)).toEqual(['Asha', 'Chausiku'])
  })

  it('returns to the first page whenever the list narrows', () => {
    // A filter that leaves the reader on page 7 of a 2-page result reads as an empty result.
    const component = makeComponent()
    component.codes = listing

    component.codePage = 6
    component.setCodeFilter('asha')
    expect(component.codePage).toBe(0)

    component.codePage = 6
    component.setCodeState('used')
    expect(component.codePage).toBe(0)
  })

  it('pages a long list without losing anyone off the end', () => {
    const component = makeComponent()
    const many = []
    for (let i = 0; i < 120; i++) { many.push(codeUser(`p${i}`, 'none', { name: `Person ${i}` })) }
    component.codes = { claimField: null, users: many }

    expect(component.codePageCount).toBe(3)
    expect(component.codePageRows.length).toBe(50)

    component.codePage = 2
    expect(component.codePageRows.length).toBe(20)
    expect(component.codePageRows[19].name).toBe('Person 119')
  })

  it('reports one page, not zero, for an empty result', () => {
    const component = makeComponent()
    component.codes = { claimField: null, users: [] }

    expect(component.codePageCount).toBe(1)
    expect(component.codePageRows).toEqual([])
  })

  it('names each state in words rather than showing the raw key', () => {
    const component = makeComponent()

    expect(component.codeStateLabel('used')).toBe('Used')
    expect(component.codeStateLabel('issued')).toBe('Given out, not used')
    expect(component.codeStateLabel('revoked')).toBe('Revoked')
    expect(component.codeStateLabel('none')).toBe('No code yet')
    // An unknown state must not render blank — it reads as "no answer" rather than "unrecognised".
    expect(component.codeStateLabel('something-new')).toBe('No code yet')
  })

  it('counts only the already-registered among those held back', () => {
    const component = makeComponent()

    const count = component.heldBackUsedCount({
      heldBack: [
        { userProfileId: 'p1', reason: 'already_used' },
        { userProfileId: 'p2', reason: 'not_replacing_issued' },
        { userProfileId: 'p3', reason: 'already_used' }
      ]
    })

    expect(count).toBe(2)
  })

  it('survives a mint result carrying no held-back list at all', () => {
    const component = makeComponent()

    expect(component.heldBackUsedCount({})).toBe(0)
    expect(component.heldBackUsedCount(null)).toBe(0)
  })
})

describe('GroupSyncSetupComponent — the run acts on exactly the filtered rows', () => {
  // THE BUG THIS GUARDS. The mint used to send server-side rules and let the server re-derive its own
  // set, so the on-screen filters (text, location, confirmed) were ignored and the count was the whole
  // roster. The visible set IS the run now.
  const listing = () => ({
    claimField: null,
    users: [
      codeUser('a', 'none', { fromRoster: true, confirmed: false, locationIds: ['S1', 'd1'] }),
      codeUser('b', 'none', { fromRoster: true, confirmed: false, locationIds: ['S1', 'd1'] }),
      codeUser('c', 'none', { fromRoster: false, confirmed: false, locationIds: ['S2', 'd1'] }),
      codeUser('d', 'none', { fromRoster: true, confirmed: true, locationIds: ['S2', 'd1'] })
    ]
  })

  it('counts only the visible location, not the whole roster', () => {
    const component = makeComponent()
    component.codes = listing()
    component.locationFilterId = 'S1'

    expect(component.filteredCodeUsers.map((u: any) => u.userProfileId)).toEqual(['a', 'b'])
    expect(component.codeTargetCount).toBe(2)
  })

  it('drops non-roster people from the visible set when rosterOnly is on', () => {
    const component = makeComponent()
    component.codes = listing()
    component.rosterOnly = true

    expect(component.filteredCodeUsers.map((u: any) => u.userProfileId)).toEqual(['a', 'b', 'd'])
  })

  it('filters by whether the person is already on a device', () => {
    const component = makeComponent()
    component.codes = listing()

    component.confirmedFilter = 'unconfirmed'
    expect(component.filteredCodeUsers.map((u: any) => u.userProfileId)).toEqual(['a', 'b', 'c'])
    component.confirmedFilter = 'confirmed'
    expect(component.filteredCodeUsers.map((u: any) => u.userProfileId)).toEqual(['d'])
  })

  it('subtracts unticked (excluded) rows from the run', () => {
    const component = makeComponent()
    component.codes = listing()
    component.setMintSelected({ userProfileId: 'a' }, false)

    expect(component.mintTargets.map((u: any) => u.userProfileId)).toEqual(['b', 'c', 'd'])
    expect(component.codeTargetCount).toBe(3)
  })

  it('mints exactly the visible ticked ids, and never an empty list (which the server reads as everyone)', async () => {
    const component = makeComponent()
    const post = jasmine.createSpy('post').and.returnValue({ toPromise: async () => ({ ok: true, codes: [] }) })
    component.http = { post }
    component.codes = listing()
    component.locationFilterId = 'S1'
    component.codesAcknowledged = true

    await component.issueCodes()
    expect(post.calls.count()).toBe(1)
    expect(post.calls.mostRecent().args[1].userProfileIds).toEqual(['a', 'b'])

    // Nothing visible to mint -> must not POST (empty ids would mint for the whole group server-side).
    post.calls.reset()
    component.confirmedFilter = 'confirmed'   // only 'd', which is excluded by default below
    component.excludedIds = new Set(['d'])
    component.codesAcknowledged = true
    await component.issueCodes()
    expect(post.calls.count()).toBe(0)
  })
})

describe('GroupSyncSetupComponent — already-registered people', () => {
  it('excludes confirmed (already-claimed) people from the run by default when the list loads', async () => {
    const component = makeComponent()
    component.http = { get: () => ({ toPromise: async () => ({
      users: [
        codeUser('a', 'none', { confirmed: false }),
        codeUser('b', 'none', { confirmed: true }),
        codeUser('c', 'none', { confirmed: true })
      ]
    }) }) }

    await component.loadCodes()

    expect([...component.excludedIds].sort()).toEqual(['b', 'c'])
    expect(component.confirmedInMintSet).toBe(0)
  })

  it('warns once a confirmed person is ticked back into the run', () => {
    const component = makeComponent()
    component.codes = { users: [codeUser('b', 'none', { confirmed: true })] }
    component.excludedIds = new Set(['b'])
    expect(component.confirmedInMintSet).toBe(0)

    component.setMintSelected({ userProfileId: 'b' }, true)
    expect(component.confirmedInMintSet).toBe(1)
  })
})

/**
 * "Apply these settings to every user": an act, not a setting. Nothing stores it; each save carries
 * it only if ticked for that save, since every scope reset costs a tablet a full re-download.
 */
describe('GroupSyncSetupComponent — applying group settings to every user', () => {
  function savingComponent() {
    const component = makeComponent()
    const calls: Array<any> = []
    component.groupsService = {
      getSyncSettings: async () => ({}),
      updateSyncSettings: async (groupId: any, improvedSync: any, reset: any) => { calls.push({ groupId, improvedSync, reset }) }
    }

    component.initialMode = 'improved'
    component.config.mode = 'improved'
    return { component, calls }
  }

  /** Tick the box the way the screen does: preview fetched and read, then agreed to. */
  function armReset(component: any, preview: any = { reset: 640, resyncing: 640, reonboarding: 600 }) {
    component.resetUserSyncSettings = true
    component.resetPreview = preview
    component.confirmReset = true
  }

  it('does not ask for a reset unless the box was ticked', async () => {
    const { component, calls } = savingComponent()

    await component.save()

    expect(calls.length).toBe(1)
    // ADMIT CASE: the ordinary save still goes through, it just carries no reset.
    expect(calls[0].reset).toBe(false)
  })

  it('sends ONLY the sync settings for this group, never the whole group document', async () => {
    // The old save posted the whole group back (roles, surveys, releases...), which let the sync
    // permission rewrite parts it does not own. The new route takes config.improvedSync and nothing else.
    const { component, calls } = savingComponent()

    component.config.syncLevel = '2-way'

    await component.save()

    expect(calls[0].groupId).toBe('group-1')
    expect(calls[0].improvedSync.syncLevel).toBe('2-way')
    expect(calls[0].improvedSync.roles).toBeUndefined()
  })

  it('carries the reset when the box is ticked', async () => {
    const { component, calls } = savingComponent()
    armReset(component)

    await component.save()

    expect(calls[0].reset).toBe(true)
  })

  it('unticks itself after a successful save, so one tick is one reset', async () => {
    const { component } = savingComponent()
    armReset(component)

    await component.save()

    expect(component.resetUserSyncSettings).toBe(false)
  })

  it('will not save a reset until the admin has SEEN the number', () => {
    const { component } = savingComponent()
    component.resetUserSyncSettings = true

    // Ticked, but no preview has come back yet.
    expect(component.canSave).toBe(false)

    component.resetPreview = { reset: 640, resyncing: 640, reonboarding: 600 }
    // Seen, but not agreed to.
    expect(component.canSave).toBe(false)

    component.confirmReset = true
    expect(component.canSave).toBe(true)
  })

  it('FAILS CLOSED when the preview could not be read', async () => {
    // An unknown blast radius must never be waved through as if it were a small one.
    const { component } = savingComponent()
    component.http = { get: () => ({ toPromise: async () => { throw new Error('boom') } }) }

    await component.onResetToggled(true)

    expect(component.resetPreviewFailed).toBe(true)
    expect(component.resetPreview).toBe(null)
    expect(component.canSave).toBe(false)
  })

  it('ADMIT CASE: an ordinary save is unaffected by any of this', () => {
    const { component } = savingComponent()

    expect(component.resetUserSyncSettings).toBe(false)
    expect(component.canSave).toBe(true)
  })

  it('drops a stale preview when the box is unticked', async () => {
    const { component } = savingComponent()
    component.resetPreview = { reset: 640, resyncing: 640, reonboarding: 600 }
    component.confirmReset = true

    await component.onResetToggled(false)

    // Re-ticking must re-ask: the group posture above may have changed in between, which changes which
    // overrides actually matter.
    expect(component.resetPreview).toBe(null)
    expect(component.confirmReset).toBe(false)
  })

  it('stays ticked when the save FAILED, so the admin can retry without re-ticking', async () => {
    const { component } = savingComponent()
    component.groupsService.updateSyncSettings = async () => { throw new Error('boom') }
    armReset(component)

    await component.save()

    // ...and it must have actually ATTEMPTED the save. Without arming the confirmation this test
    // passed while `canSave` short-circuited `save()` entirely, which proves nothing about failure.
    expect(component.canSave).toBe(true)
    expect(component.resetUserSyncSettings).toBe(true)
    expect(component.confirmReset).toBe(true)
  })
})

describe('GroupSyncSetupComponent — loading', () => {
  it('reads its settings, entry code included, from the gated sync-settings read', async () => {
    // The general group read no longer carries the sync settings (only the mode), so the screen must
    // load them from GET /nest/group/sync/:groupId, which only the sync permission reaches.
    const component = makeComponent()
    component.groupsService = { getSyncSettings: async () => ({ mode: 'improved', syncLevel: '2-way', entryCode: 'K7QM2XPD' }) }

    await component.ngOnInit()

    expect(component.config.syncLevel).toBe('2-way')
    expect(component.config.entryCode).toBe('K7QM2XPD')
    expect(component.initialMode).toBe('improved')
  })
})

describe('codeCsvText — the registration-codes CSV', () => {
  it('prefixes a cell that a spreadsheet would run as a formula', () => {
    const csv = codeCsvText([{ name: '=HYPERLINK("http://x")', place: '+1+1', claimValue: '@SUM(A1)', code: '-2+3' }])
    expect(csv.split('\r\n')[1]).toBe(`"'=HYPERLINK(""http://x"")","'+1+1","'@SUM(A1)","'-2+3"`)
  })

  it('prefixes a cell starting with a tab or a carriage return', () => {
    const csv = codeCsvText([{ name: '\tx', place: '\rx', claimValue: '', code: 'ABC123' }])
    expect(csv.split('\r\n')[1]).toBe(`"'\tx","'\rx","","ABC123"`)
  })

  it('leaves plain names, numbers and codes as they are', () => {
    const csv = codeCsvText([{ name: 'Amina Juma', place: 'School 1', claimValue: '-12', code: '0042' }])
    expect(csv).toBe('name,place,claimValue,code\r\n"Amina Juma","School 1","-12","0042"')
  })
})

const TWO_CARDS = `<div class="cards-row">
  <mat-card class="card" style="display:flex; flex-direction:column"><div style="height:120px"></div></mat-card>
  <mat-card class="card" style="display:flex; flex-direction:column"><div style="height:200px"></div></mat-card>
</div>`

/** Two cards of known content height, laid out by the Sync Setup stylesheet. */
@Component({
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<div class="sync-setup">${TWO_CARDS}</div>`,
  styleUrls: ['./group-sync-setup.component.css']
})
class SyncSetupCardsComponent {}

/** The same two cards, laid out by the per-user Sync scope stylesheet. */
@Component({
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<div class="sync-scope">${TWO_CARDS}</div>`,
  styleUrls: ['../group-user-sync-scope/group-user-sync-scope.component.css']
})
class SyncScopeCardsComponent {}

for (const [screen, host] of [['Sync Setup', SyncSetupCardsComponent], ['Sync scope', SyncScopeCardsComponent]] as const) {
  describe(`${screen} — card layout`, () => {
    const frame = window.frameElement as HTMLElement
    let originalWidth = ''
    let fixture: any

    beforeEach(() => { originalWidth = frame.style.width })
    afterEach(() => {
      fixture?.destroy()
      frame.style.width = originalWidth
    })

    /** Renders the cards in a window of the given width and returns their boxes. */
    function cardBoxesAt(width: number): DOMRect[] {
      frame.style.width = `${width}px`
      expect(window.innerWidth).toBe(width)
      fixture = TestBed.createComponent<any>(host)
      fixture.detectChanges()
      return Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.card')).map(card => card.getBoundingClientRect())
    }

    it('stacks both cards at full height in a narrow window', () => {
      const [first, second] = cardBoxesAt(700)

      expect(first.height).toBeGreaterThanOrEqual(120)
      expect(second.height).toBeGreaterThanOrEqual(200)
      expect(second.top).toBeGreaterThanOrEqual(first.bottom)
    })

    it('keeps the cards side by side, equal width, in a wide window', () => {
      const [first, second] = cardBoxesAt(1200)

      expect(first.height).toBeGreaterThanOrEqual(120)
      expect(second.top).toBe(first.top)
      expect(second.width).toBeCloseTo(first.width, 0)
    })
  })
}
