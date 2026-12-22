/**
 * v3.50.3 upgrade: every existing group database gets the current `_design/roster-guard`.
 * A guard change is inert until the design document is rewritten; new groups get it from the
 * roster module's groupNew hook, existing groups from this step. Database mock keyed `<dbName>/<docId>`.
 */
const store = new Map()
const failing = new Set()
jest.mock('../db.js', () => function DB (name) {
  return {
    get: async (id) => {
      if (failing.has(name)) { throw Object.assign(new Error('couch down'), { status: 500 }) }
      if (store.has(`${name}/${id}`)) { return store.get(`${name}/${id}`) }
      throw Object.assign(new Error('missing'), { status: 404 })
    },
    put: async (doc) => { store.set(`${name}/${doc._id}`, { ...doc, _rev: '2-x' }); return { ok: true } }
  }
})

const { installRosterGuardOnGroups } = require('./v3.50.3.js')
const { DDOC_ID, buildDesignDoc } = require('../security/validate-doc-update.js')

beforeEach(() => { store.clear(); failing.clear() })

test('creates the guard where missing, replaces a stale one, leaves a current one alone', async () => {
  store.set(`group-stale/${DDOC_ID}`, { _id: DDOC_ID, _rev: '1-a', validate_doc_update: 'function () {}' })
  store.set(`group-current/${DDOC_ID}`, { ...buildDesignDoc(), _rev: '1-b' })
  const result = await installRosterGuardOnGroups({ groupIds: ['group-new', 'group-stale', 'group-current'] })
  expect(result).toEqual({ created: 1, updated: 1, unchanged: 1, failed: 0 })
  expect(store.get(`group-new/${DDOC_ID}`).validate_doc_update).toBe(buildDesignDoc().validate_doc_update)
  expect(store.get(`group-stale/${DDOC_ID}`).validate_doc_update).toBe(buildDesignDoc().validate_doc_update)
  expect(store.get(`group-current/${DDOC_ID}`)._rev).toBe('1-b')
})

test('one failing group is counted and the rest still get the guard', async () => {
  failing.add('group-broken')
  const result = await installRosterGuardOnGroups({ groupIds: ['group-broken', 'group-ok'] })
  expect(result).toEqual({ created: 1, updated: 0, unchanged: 0, failed: 1 })
  expect(store.has(`group-ok/${DDOC_ID}`)).toBe(true)
})
