/**
 * The per-group module registry: one doc in the group database recording which modules are enabled,
 * independent of T_MODULES. Pure over an injected db ({get, put}); a missing doc reads as nothing enabled.
 */

const { readRegistry, enableInRegistry, disableInRegistry, effectiveModuleIds, siteModuleIds, REGISTRY_DOC_ID } = require('./module-registry.js')

// Minimal in-memory CouchDB stand-in: get rejects 404 when absent, put assigns a rev.
function fakeDb (seed) {
  const store = seed ? { [seed._id]: seed } : {}
  return {
    store,
    async get (id) {
      if (!store[id]) { const e = new Error('missing'); e.status = 404; throw e }
      return store[id]
    },
    async put (doc) {
      store[doc._id] = { ...doc, _rev: '1-x' }
      return { ok: true, id: doc._id, rev: '1-x' }
    }
  }
}

const roster = { id: 'roster', version: null }

describe('per-group module registry', () => {

  it('reads an empty registry when the doc does not exist yet', async () => {
    const reg = await readRegistry(fakeDb())
    expect(reg.modules).toEqual([])
  })

  it('enable adds the module, stamped, and persists the doc', async () => {
    const db = fakeDb()
    await enableInRegistry(db, roster)
    const reg = await readRegistry(db)
    expect(reg.modules.map(m => m.id)).toEqual(['roster'])
    expect(db.store[REGISTRY_DOC_ID]).toBeDefined()
  })

  it('enabling the same module twice is idempotent (no duplicate row)', async () => {
    const db = fakeDb()
    await enableInRegistry(db, roster)
    await enableInRegistry(db, roster)
    const reg = await readRegistry(db)
    expect(reg.modules.map(m => m.id)).toEqual(['roster'])
  })

  it('disable removes the module and records a per-group opt-out', async () => {
    const db = fakeDb()
    await enableInRegistry(db, roster)
    await disableInRegistry(db, 'roster')
    const reg = await readRegistry(db)
    expect(reg.modules).toEqual([])
    expect(reg.disabled).toEqual(['roster'])
  })

  it('disabling a module never enabled here still records an opt-out (turns off an instance-wide default)', async () => {
    const db = fakeDb()
    await disableInRegistry(db, 'roster')
    const reg = await readRegistry(db)
    expect(reg.modules).toEqual([])
    expect(reg.disabled).toEqual(['roster'])
  })

  it('re-enabling clears the opt-out so an instance-wide module comes back', async () => {
    const db = fakeDb()
    await disableInRegistry(db, 'roster')
    await enableInRegistry(db, roster)
    const reg = await readRegistry(db)
    expect(reg.disabled).toEqual([])
    expect(reg.modules.map(m => m.id)).toEqual(['roster'])
  })

  it('retries the write past a CouchDB revision conflict (409) instead of throwing', async () => {
    const db = fakeDb()
    const realPut = db.put.bind(db)
    let firstPut = true
    db.put = async (doc) => {
      if (firstPut) { firstPut = false; const e = new Error('conflict'); e.status = 409; throw e }
      return realPut(doc)
    }
    await enableInRegistry(db, roster) // must not reject
    expect((await readRegistry(db)).modules.map(m => m.id)).toEqual(['roster'])
  })
})

// The one copy of the effective rule (owner, 2026-11-13): (T_MODULES ∪ registry.modules) − registry.disabled.
// GET /api/:groupId/modules and form-sharing's own gate both call it.
describe('effectiveModuleIds', () => {
  const reg = (modules = [], disabled = []) => ({ modules: modules.map(id => ({ id })), disabled })

  it('is the union of instance-wide and per-group, without repeats', () => {
    expect(effectiveModuleIds(['csv', 'roster'], reg(['roster', 'form-sharing']))).toEqual(['csv', 'roster', 'form-sharing'])
  })

  it('a group opt-out removes an instance-wide module', () => {
    expect(effectiveModuleIds(['csv', 'roster'], reg([], ['csv']))).toEqual(['roster'])
  })

  it('a group opt-out removes a per-group module too', () => {
    expect(effectiveModuleIds([], reg(['form-sharing'], ['form-sharing']))).toEqual([])
  })

  it('a registry with no lists (a group that predates it) gives the instance-wide set', () => {
    expect(effectiveModuleIds(['csv'], {})).toEqual(['csv'])
    expect(effectiveModuleIds(undefined, reg(['csv']))).toEqual(['csv'])
  })
})

describe('siteModuleIds -- T_MODULES, parsed as the module loader parses it', () => {
  const saved = process.env.T_MODULES
  afterEach(() => { if (saved === undefined) delete process.env.T_MODULES; else process.env.T_MODULES = saved })

  it('reads the single-quoted list the rig sets', () => {
    process.env.T_MODULES = "['csv', 'class', 'roster']"
    expect(siteModuleIds()).toEqual(['csv', 'class', 'roster'])
  })

  it('is empty when unset', () => {
    delete process.env.T_MODULES
    expect(siteModuleIds()).toEqual([])
  })
})
