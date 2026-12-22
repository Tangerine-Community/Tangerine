import { BadRequestException } from '@nestjs/common'
import { assertOpenRegistrationConsistent, GroupService, NEW_GROUP_IMPROVED_SYNC } from './group.service'

/**
 * An Open group syncs upload-only or own records; the save refuses Open with sync by location. Codes are allowed in both modes.
 */
const improved = (over) => ({ ...NEW_GROUP_IMPROVED_SYNC, ...over })

describe('assertOpenRegistrationConsistent', () => {
  it('refuses Open with two-way sync by location', () => {
    expect(() => assertOpenRegistrationConsistent(improved({ registrationMode: 'open', syncLevel: '2-way', defaultDirection: 'both' })))
      .toThrow(BadRequestException)
  })

  it('admits Open with two-way own records', () => {
    expect(() => assertOpenRegistrationConsistent(improved({ registrationMode: 'open', syncLevel: '2-way', defaultDirection: 'up' })))
      .not.toThrow()
  })

  it('admits Open with an entry code', () => {
    expect(() => assertOpenRegistrationConsistent(improved({ registrationMode: 'open', syncLevel: '1-way', entryCode: 'ABC123' })))
      .not.toThrow()
  })

  it('admits Open with a claim field', () => {
    expect(() => assertOpenRegistrationConsistent(improved({ registrationMode: 'open', syncLevel: '1-way', registrationClaimField: 'phone' })))
      .not.toThrow()
  })

  it('admits Open upload-only with no codes', () => {
    expect(() => assertOpenRegistrationConsistent(improved({ registrationMode: 'open', syncLevel: '1-way', entryCode: '', registrationClaimField: '' })))
      .not.toThrow()
  })

  it('admits Closed with 2-way, a code and a claim field', () => {
    expect(() => assertOpenRegistrationConsistent(improved({
      registrationMode: 'closed', syncLevel: '2-way', defaultDirection: 'both', entryCode: 'ABC123', registrationClaimField: 'phone'
    }))).not.toThrow()
  })

  it('leaves a legacy-mode group alone', () => {
    expect(() => assertOpenRegistrationConsistent(improved({ mode: 'legacy', registrationMode: 'open', syncLevel: '2-way' })))
      .not.toThrow()
  })
})

describe('GroupService.updateSyncSettings with an Open group', () => {
  function serviceWith (stored) {
    const db = {
      stored: JSON.parse(JSON.stringify(stored)),
      puts: 0,
      async get () { return JSON.parse(JSON.stringify(db.stored)) },
      async put (doc) { db.puts++; db.stored = { ...doc, _rev: doc._rev + '+' }; return { ok: true } }
    }
    const service = Object.create(GroupService.prototype) as GroupService
    ;(service as any).groupsDb = db
    ;(service as any).applyImprovedSyncToAppConfig = async () => {}
    return { service, db }
  }

  it('rejects Open + sync by location and writes nothing', async () => {
    const { service, db } = serviceWith({ _id: 'group-a', _rev: '1-x', config: { improvedSync: improved({}) } })
    await expect(service.updateSyncSettings('group-a', improved({ registrationMode: 'open', syncLevel: '2-way', defaultDirection: 'both' })))
      .rejects.toThrow(BadRequestException)
    expect(db.puts).toBe(0)
  })

  it('saves Open + own records', async () => {
    const { service, db } = serviceWith({ _id: 'group-a', _rev: '1-x', config: { improvedSync: improved({}) } })
    await service.updateSyncSettings('group-a', improved({ registrationMode: 'open', syncLevel: '2-way', defaultDirection: 'up' }))
    expect(db.stored.config.improvedSync.syncLevel).toBe('2-way')
  })

  it('saves Closed + 2-way', async () => {
    const { service, db } = serviceWith({ _id: 'group-a', _rev: '1-x', config: { improvedSync: improved({}) } })
    await service.updateSyncSettings('group-a', improved({ registrationMode: 'closed', syncLevel: '2-way' }))
    expect(db.stored.config.improvedSync.syncLevel).toBe('2-way')
  })
})
