const { DOC_ID, readSiteDefaults, addSiteDefault, removeSiteDefault, applySiteDefaultsToNewGroup } = require('./site-module-defaults.js')
const { readManifest } = require('./manifest.js')

const fakeDb = ({ conflictsOnce = false } = {}) => {
  const docs = new Map()
  let conflicts = conflictsOnce ? 1 : 0
  const fail = (status) => Object.assign(new Error(String(status)), { status })
  return {
    docs,
    get: async (id) => { if (!docs.has(id)) throw fail(404); return { ...docs.get(id) } },
    put: async (doc) => {
      if (conflicts > 0) {
        conflicts--
        docs.set(doc._id, { _id: doc._id, _rev: '9-other', modules: ['roster'] })
        throw fail(409)
      }
      docs.set(doc._id, { ...doc, _rev: `${parseInt((doc._rev || '0').split('-')[0], 10) + 1}-x` })
      return { ok: true }
    }
  }
}

describe('site module defaults', () => {
  it('uses a _local doc id, so it never shows up as a group', () => {
    expect(DOC_ID).toBe('_local/site-module-defaults')
  })

  it('reads [] when the doc is missing', async () => {
    expect(await readSiteDefaults(fakeDb())).toEqual([])
  })

  it('add is idempotent', async () => {
    const db = fakeDb()
    await addSiteDefault(db, 'xlsform')
    expect(await addSiteDefault(db, 'xlsform')).toEqual(['xlsform'])
    expect(db.docs.get(DOC_ID).modules).toEqual(['xlsform'])
  })

  it('remove of an absent id is a no-op', async () => {
    const db = fakeDb()
    await addSiteDefault(db, 'roster')
    expect(await removeSiteDefault(db, 'xlsform')).toEqual(['roster'])
  })

  it('remove takes the id out', async () => {
    const db = fakeDb()
    await addSiteDefault(db, 'roster')
    expect(await removeSiteDefault(db, 'roster')).toEqual([])
  })

  it('a conflicting write is re-read and retried once, keeping both admins\' changes', async () => {
    const db = fakeDb({ conflictsOnce: true })
    expect(await addSiteDefault(db, 'xlsform')).toEqual(['roster', 'xlsform'])
    expect(db.docs.get(DOC_ID).modules).toEqual(['roster', 'xlsform'])
  })
})

describe('applySiteDefaultsToNewGroup', () => {
  const run = async (defaults, enableOne) => {
    const groupsDb = fakeDb()
    if (defaults) groupsDb.docs.set(DOC_ID, { _id: DOC_ID, modules: defaults })
    return applySiteDefaultsToNewGroup({ groupsDb, readManifest, enableOne })
  }

  it('enables every default, in order', async () => {
    const calls = []
    const out = await run(['xlsform', 'roster'], async (m) => { calls.push(m.id); return { status: 'enabled' } })
    expect(calls).toEqual(['xlsform', 'roster'])
    expect(out).toEqual([{ id: 'xlsform', status: 'enabled' }, { id: 'roster', status: 'enabled' }])
  })

  it('skips a system, unknown or unsafe id without throwing', async () => {
    const calls = []
    const out = await run(['csv', 'no-such-module', '../_users', 'xlsform'], async (m) => { calls.push(m.id); return { status: 'enabled' } })
    expect(calls).toEqual(['xlsform'])
    expect(out.map(r => r.status)).toEqual(['skipped', 'skipped', 'skipped', 'enabled'])
  })

  it('a module that fails is reported and the rest still run', async () => {
    const out = await run(['xlsform', 'roster'], async (m) => {
      if (m.id === 'xlsform') throw new Error('boom')
      return { status: 'enabled' }
    })
    expect(out).toEqual([{ id: 'xlsform', status: 'failed', error: 'boom' }, { id: 'roster', status: 'enabled' }])
  })

  it('no defaults means no calls', async () => {
    const enableOne = jest.fn()
    expect(await run(null, enableOne)).toEqual([])
    expect(enableOne).not.toHaveBeenCalled()
  })
})
