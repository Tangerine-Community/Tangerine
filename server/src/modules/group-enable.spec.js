/**
 * D1c logic: enable one module for one group. Injected deps, so ordering + fail-closed behaviour are
 * proven without a server or CouchDB. The route (supertest) is a thin wrapper over this.
 */

const { enableModuleForGroup, enableModuleForAllGroups } = require('./group-enable.js')
const { readRegistry, REGISTRY_DOC_ID } = require('./module-registry.js')

function fakeDb () {
  const store = {}
  return {
    store,
    async get (id) { if (!store[id]) { const e = new Error('missing'); e.status = 404; throw e } return store[id] },
    async put (doc) { store[doc._id] = { ...doc, _rev: '1-x' }; return { ok: true } }
  }
}

const rosterCore = { id: 'roster', version: null, runtime: 'nest', provides: ['roster'] }
const rosterImport = { id: 'roster-import', runtime: 'hooks', uses: ['roster'] }
const csv = { id: 'csv', runtime: 'hooks', provides: [] }

describe('enableModuleForGroup', () => {

  it('blocks on an unmet prereq and writes nothing', async () => {
    const db = fakeDb()
    let installed = false
    const res = await enableModuleForGroup({ db, manifest: rosterImport, enabledManifests: [csv], install: async () => { installed = true } })
    expect(res.status).toBe('blocked')
    expect(res.missingProvides).toEqual(['roster'])
    expect(installed).toBe(false)
    expect(db.store[REGISTRY_DOC_ID]).toBeUndefined()
  })

  it('installs BEFORE writing the registry marker, and reports restartRequired for a nest module', async () => {
    const db = fakeDb()
    const order = []
    const res = await enableModuleForGroup({
      db, manifest: rosterCore, enabledManifests: [],
      install: async () => { order.push('install'); expect(db.store[REGISTRY_DOC_ID]).toBeUndefined() }
    })
    expect(res.status).toBe('enabled')
    expect(res.restartRequired).toBe(true)
    expect(order).toEqual(['install'])
    expect((await readRegistry(db)).modules.map(m => m.id)).toEqual(['roster'])
  })

  it('is a no-op when already enabled (install not re-run)', async () => {
    const db = fakeDb()
    await enableModuleForGroup({ db, manifest: csv, enabledManifests: [], install: async () => {} })
    let reran = false
    const res = await enableModuleForGroup({ db, manifest: csv, enabledManifests: [csv], install: async () => { reran = true } })
    expect(res.status).toBe('already-enabled')
    expect(reran).toBe(false)
  })

  it('force re-runs the install for an already-enabled module (migrate button)', async () => {
    const db = fakeDb()
    await enableModuleForGroup({ db, manifest: csv, enabledManifests: [], install: async () => {} })
    let reran = false
    const res = await enableModuleForGroup({ db, manifest: csv, enabledManifests: [csv], force: true, install: async () => { reran = true } })
    expect(res.status).toBe('migrated')
    expect(reran).toBe(true)
  })
})

describe('enableModuleForGroup -- Admin gets the module permissions (owner 2026-11-24)', () => {
  it('grants after the install and before the registry marker', async () => {
    const db = fakeDb()
    const order = []
    await enableModuleForGroup({
      db, manifest: csv, enabledManifests: [],
      install: async () => { order.push('install') },
      grant: async () => { order.push('grant'); expect(db.store[REGISTRY_DOC_ID]).toBeUndefined() }
    })
    expect(order).toEqual(['install', 'grant'])
    expect((await readRegistry(db)).modules.map(m => m.id)).toEqual(['csv'])
  })

  it('a blocked enable grants nothing', async () => {
    let granted = false
    await enableModuleForGroup({ db: fakeDb(), manifest: rosterImport, enabledManifests: [csv], install: async () => {}, grant: async () => { granted = true } })
    expect(granted).toBe(false)
  })
})

describe('enableModuleForAllGroups (site-wide)', () => {

  it('enables across every group and returns a per-group result', async () => {
    const seen = []
    const out = await enableModuleForAllGroups({
      groups: ['group-a', 'group-b', 'group-c'],
      enableOne: async (g) => { seen.push(g); return { status: 'enabled', restartRequired: false } }
    })
    expect(seen).toEqual(['group-a', 'group-b', 'group-c'])
    expect(out.results.map(r => r.groupId)).toEqual(['group-a', 'group-b', 'group-c'])
  })

  it('does not throw when one group is blocked -- it is reported', async () => {
    const out = await enableModuleForAllGroups({
      groups: ['group-a', 'group-b'],
      enableOne: async (g) => g === 'group-b'
        ? { status: 'blocked', missingProvides: ['roster'] }
        : { status: 'enabled', restartRequired: false }
    })
    expect(out.results.find(r => r.groupId === 'group-b').status).toBe('blocked')
  })

  it('one nest group means one restartRequired for the whole run', async () => {
    const out = await enableModuleForAllGroups({
      groups: ['group-a', 'group-b'],
      enableOne: async (g) => ({ status: 'enabled', restartRequired: g === 'group-b' })
    })
    expect(out.restartRequired).toBe(true)
  })
})
