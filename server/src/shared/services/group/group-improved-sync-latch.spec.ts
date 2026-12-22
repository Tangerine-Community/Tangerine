import { assertImprovedSyncNotReverted, NEW_GROUP_IMPROVED_SYNC } from './group.service'

/**
 * D45 server-side latch, as a pure check of the STORED group against the settings about to be saved.
 * updateSyncSettings runs it on the copy it is about to write, inside its retry loop.
 */
const improvedGroup = (mode) => (<any>{
  _id: 'group-a',
  config: { improvedSync: { ...NEW_GROUP_IMPROVED_SYNC, mode } }
})

describe('GroupService improved-sync latch', () => {

  it('stamps new groups as improved with open registration and upload-only sync', () => {
    expect(NEW_GROUP_IMPROVED_SYNC.mode).toBe('improved')
    expect(NEW_GROUP_IMPROVED_SYNC.registrationMode).toBe('open')
    expect(NEW_GROUP_IMPROVED_SYNC.syncLevel).toBe('1-way')
    expect(NEW_GROUP_IMPROVED_SYNC.defaultDirection).toBe('up')
  })

  it('rejects moving a persisted improved group back to legacy', () => {
    expect(() => assertImprovedSyncNotReverted(improvedGroup('improved'), improvedGroup('legacy').config.improvedSync))
      .toThrow(/As-is sync is not permitted/)
  })

  it('rejects a group update that drops improvedSync entirely', () => {
    expect(() => assertImprovedSyncNotReverted(improvedGroup('improved'), undefined))
      .toThrow(/As-is sync is not permitted/)
  })

  it('allows an improved group to keep saving other improved settings', () => {
    expect(() => assertImprovedSyncNotReverted(improvedGroup('improved'), improvedGroup('improved').config.improvedSync)).not.toThrow()
  })

  it('leaves a pre-existing legacy group free to stay legacy', () => {
    expect(() => assertImprovedSyncNotReverted(<any>{ _id: 'group-old', config: {} }, undefined)).not.toThrow()
  })

  it('does not block a group with nothing stored', () => {
    expect(() => assertImprovedSyncNotReverted(null, improvedGroup('legacy').config.improvedSync)).not.toThrow()
  })

})
