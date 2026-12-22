import { GroupService, NEW_GROUP_IMPROVED_SYNC } from './group.service'

/**
 * Saving a group's sync settings (POST nest/group/sync/:groupId, can_access_configure_sync) changes `config.improvedSync` and nothing
 * else in the group document (no `roles`, `onlineSurveys`, `releases` or `label`); it takes one subtree from the request.
 */
function serviceWith (stored) {
  const written = []
  const db = {
    stored: JSON.parse(JSON.stringify(stored)),
    beforeNextPut: null as null | ((doc) => any),
    async get () { if (!db.stored) { const e: any = new Error('missing'); e.status = 404; throw e } return JSON.parse(JSON.stringify(db.stored)) },
    async put (doc) {
      if (db.beforeNextPut) {
        // Another writer saves first: our copy is now stale.
        const other = db.beforeNextPut; db.beforeNextPut = null
        db.stored = { ...other(db.stored), _rev: db.stored._rev + '+' }
        const e: any = new Error('conflict'); e.status = 409; throw e
      }
      if (doc._rev !== db.stored._rev) { const e: any = new Error('conflict'); e.status = 409; throw e }
      written.push(JSON.parse(JSON.stringify(doc)))
      db.stored = { ...JSON.parse(JSON.stringify(doc)), _rev: doc._rev + '+' }
      return { ok: true }
    }
  }
  const service = Object.create(GroupService.prototype) as GroupService
  ;(service as any).groupsDb = db
  const appConfigWrites = []
  ;(service as any).applyImprovedSyncToAppConfig = async (group) => { appConfigWrites.push(group) }
  return { service, written, db, appConfigWrites }
}

const stored = {
  _id: 'group-a',
  _rev: '3-x',
  label: 'A',
  roles: [{ role: 'teacher', permissions: ['can_access_data'] }],
  releases: [{ buildId: 'secret-build' }],
  onlineSurveys: [{ formId: 'f1', published: true, locked: true, uploadKey: 'real-key' }],
  config: { sync: { couchdbSync: true }, improvedSync: { ...NEW_GROUP_IMPROVED_SYNC, entryCode: 'K7QM2XPD' } }
}

const newSettings = { ...NEW_GROUP_IMPROVED_SYNC, registrationMode: 'closed', syncLevel: '2-way', entryCode: 'NEWCODE1' }

describe('GroupService.updateSyncSettings', () => {
  it('saves the new sync settings', async () => {
    const { service, db } = serviceWith(stored)
    await service.updateSyncSettings('group-a', newSettings)
    expect(db.stored.config.improvedSync).toEqual(newSettings)
  })

  it('keeps every other part of the group exactly as stored', async () => {
    const { service, db } = serviceWith(stored)
    await service.updateSyncSettings('group-a', newSettings)
    expect(db.stored.label).toBe('A')
    expect(db.stored.roles).toEqual(stored.roles)
    expect(db.stored.releases).toEqual(stored.releases)
    expect(db.stored.onlineSurveys).toEqual(stored.onlineSurveys)
    // Other config keys (e.g. config.sync, written by modules/sync) are not the sync screen's to drop.
    expect(db.stored.config.sync).toEqual({ couchdbSync: true })
  })

  it('cannot be used to change roles, surveys or releases even if the caller sends them inside the settings', async () => {
    const { service, db } = serviceWith(stored)
    await service.updateSyncSettings('group-a', <any>{ ...newSettings, roles: [{ role: 'x', permissions: ['can_manage_group_roles'] }] })
    expect(db.stored.roles).toEqual(stored.roles)
  })

  it('retries when another writer saved in between, and keeps that writer\'s change', async () => {
    const { service, db } = serviceWith(stored)
    db.beforeNextPut = (doc) => ({ ...doc, releases: [...doc.releases, { buildId: 'b2' }] })
    await service.updateSyncSettings('group-a', newSettings)
    expect(db.stored.config.improvedSync).toEqual(newSettings)
    expect(db.stored.releases.map(r => r.buildId)).toEqual(['secret-build', 'b2'])
  })

  it('refuses settings that are not an object', async () => {
    const { service, written } = serviceWith(stored)
    for (const bad of [undefined, null, 'improved', ['x']]) {
      await expect(service.updateSyncSettings('group-a', <any>bad)).rejects.toMatchObject({ status: 400 })
    }
    expect(written).toHaveLength(0)
  })

  it('keeps the D45 latch: an improved group cannot be switched back to As-is', async () => {
    const { service, written } = serviceWith(stored)
    await expect(service.updateSyncSettings('group-a', { ...newSettings, mode: 'legacy' }))
      .rejects.toThrow(/As-is sync is not permitted/)
    expect(written).toHaveLength(0)
  })

  it('applies the saved settings to the client app-config after saving', async () => {
    const { service, appConfigWrites } = serviceWith(stored)
    await service.updateSyncSettings('group-a', newSettings)
    expect(appConfigWrites[0].config.improvedSync).toEqual(newSettings)
    expect(appConfigWrites[0]._id).toBe('group-a')
  })

  it('there is no whole-document update left on the service', () => {
    expect((GroupService.prototype as any).update).toBeUndefined()
  })
})
