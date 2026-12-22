/**
 * The CSV template family and the reporting-headers route, tested after the gate: `csv-headers` must not let `formId` traverse out of
 * the group database, and `csv-templates/update` must not accept a `_design/*` or arbitrary `_id` (both via `util/safe-names.js`).
 * Databases are faked at the PouchDB/axios boundary; requests run over real HTTP through supertest with the real gates.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

/** Every database the routes touch, keyed by name, so a cross-database read is detectable. */
const stores = {}
/** Every URL axios was asked for, in order -- the finding-48 assertion reads this. */
const requested = []

const docsOf = (name) => (stores[name] = stores[name] || new Map())

jest.mock('pouchdb', () => {
  return function PouchDB (url) {
    // The name is the last path segment of the CouchDB URL the route built.
    const name = String(url).split('/').filter(Boolean).pop()
    const docs = docsOf(name)
    const fail = (status, message) => Object.assign(new Error(message), { status, name: message })
    return {
      dbName: name,
      post: async (doc) => {
        const id = `template-${docs.size + 1}`
        docs.set(id, { ...doc, _id: id, _rev: '1-a' })
        return { ok: true, id, rev: '1-a' }
      },
      get: async (id) => {
        if (!docs.has(id)) { throw fail(404, 'not_found') }
        return { ...docs.get(id) }
      },
      put: async (doc) => {
        const current = docs.get(doc._id)
        if (current && current._rev !== doc._rev) { throw fail(409, 'conflict') }
        const rev = `${parseInt((doc._rev || '0-x').split('-')[0], 10) + 1}-b`
        docs.set(doc._id, { ...doc, _rev: rev })
        return { ok: true, id: doc._id, rev }
      },
      remove: async (doc) => {
        docs.delete(doc._id)
        return { ok: true, id: doc._id, rev: '2-deleted' }
      },
      allDocs: async () => ({ rows: [...docs.values()].map(doc => ({ id: doc._id, doc })) })
    }
  }
})

jest.mock('axios', () => ({
  get: async (url) => {
    requested.push(url)
    // Only the group's own reporting database answers; anything else is a miss, exactly as it would be
    // if the traversal were refused upstream. The assertions below check the URL, not just the status,
    // because a traversal that 404s is still a traversal.
    const m = /\/([^/]+)-reporting\/([^/?]+)$/.exec(url)
    if (!m) { throw Object.assign(new Error('not_found'), { response: { status: 404 } }) }
    const docs = docsOf(`${m[1]}-reporting`)
    const id = decodeURIComponent(m[2])
    if (!docs.has(id)) { throw Object.assign(new Error('not_found'), { response: { status: 404 } }) }
    return { data: docs.get(id) }
  }
}))

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { belongsToGroup, permitOnGroupIf } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'

const app = express()
app.use(cookieParser())
app.use(express.json())
// Verbatim from express-app.js, same order, same gates.
app.use('/app/:groupId/csv-headers/:formId', isAuthenticated, belongsToGroup, require('./group-csv-headers.js'))
app.use('/app/:groupId/csv-templates/list', isAuthenticated, belongsToGroup, require('./group-csv-templates-list.js'))
app.use('/app/:groupId/csv-templates/create', isAuthenticated, permitOnGroupIf('can_access_download_csv'), require('./group-csv-templates-create.js'))
app.use('/app/:groupId/csv-templates/read/:templateId', isAuthenticated, belongsToGroup, require('./group-csv-templates-read.js'))
app.use('/app/:groupId/csv-templates/update', isAuthenticated, permitOnGroupIf('can_access_download_csv'), require('./group-csv-templates-update.js'))
app.use('/app/:groupId/csv-templates/delete/:templateId', isAuthenticated, permitOnGroupIf('can_access_download_csv'), require('./group-csv-templates-delete.js'))

const tokenFor = (groups) => createLoginJWT({
  username: 'analyst',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})

const EDITOR = tokenFor({ [GROUP]: ['can_access_download_csv'] })
const READER = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({ [OTHER]: ['can_access_download_csv'] })

const as = (token, method, url) => {
  const req = request(app)[method](url)
  return token ? req.set('Authorization', token) : req
}

beforeEach(() => {
  Object.keys(stores).forEach(k => delete stores[k])
  requested.length = 0
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:secret@couchdb:5984/'
})

describe('creating, listing, reading and deleting a template', () => {

  it('creates an empty template and returns it', async () => {
    const res = await as(EDITOR, 'post', `/app/${GROUP}/csv-templates/create`).send({})
    expect(res.status).toBe(200)
    expect(res.body._id).toBeTruthy()
    expect(res.body).toMatchObject({ title: '', formId: '', headers: [] })
  })

  it('puts the template in THIS group\'s database and no other', async () => {
    await as(EDITOR, 'post', `/app/${GROUP}/csv-templates/create`).send({})
    expect([...docsOf(`${GROUP}-csv-templates`).keys()]).toHaveLength(1)
    expect(stores[`${OTHER}-csv-templates`]).toBeUndefined()
  })

  it('lists what the group has', async () => {
    await as(EDITOR, 'post', `/app/${GROUP}/csv-templates/create`).send({})
    await as(EDITOR, 'post', `/app/${GROUP}/csv-templates/create`).send({})
    const res = await as(READER, 'get', `/app/${GROUP}/csv-templates/list`)
    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(2)
  })

  it('lists nothing for a group with no templates, rather than failing', async () => {
    const res = await as(READER, 'get', `/app/${GROUP}/csv-templates/list`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([])
  })

  it('reads one back by id', async () => {
    const created = (await as(EDITOR, 'post', `/app/${GROUP}/csv-templates/create`).send({})).body
    const res = await as(READER, 'get', `/app/${GROUP}/csv-templates/read/${created._id}`)
    expect(res.status).toBe(200)
    expect(res.body._id).toBe(created._id)
  })

  it('deletes one, and the list stops showing it', async () => {
    const created = (await as(EDITOR, 'post', `/app/${GROUP}/csv-templates/create`).send({})).body
    const del = await as(EDITOR, 'delete', `/app/${GROUP}/csv-templates/delete/${created._id}`)
    expect(del.status).toBe(200)
    const list = await as(READER, 'get', `/app/${GROUP}/csv-templates/list`)
    expect(list.body).toEqual([])
  })
})

// Rig, 2026-11-13: read/_all_docs, read/_security and read/_changes answered 200 with CouchDB metadata
// fetched as admin, and a template that does not exist answered 500. The template id is a caller's
// document id, so it goes through isSafeCallerDocId; a missing one is a 404.
describe('reading and deleting by id refuse CouchDB internal ids (finding F)', () => {
  const UNSAFE = [['_all_docs'], ['_security'], ['_changes'], ['_design%2Ffoo'], ['..%2F_users'], ['a%2Fb']]
  // Seeded under those ids so a handler that asks for them gets an answer, as CouchDB would give one.
  const seed = () => { for (const id of ['_all_docs', '_security', '_changes', '_design/foo', '../_users', 'a/b']) docsOf(`${GROUP}-csv-templates`).set(id, { _id: id, _rev: '1-a', secret: 'couch metadata' }) }

  it.each(UNSAFE)('read refuses %s (400)', async (id) => {
    seed()
    const res = await as(READER, 'get', `/app/${GROUP}/csv-templates/read/${id}`)
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).not.toContain('couch metadata')
  })

  it.each(UNSAFE)('delete refuses %s (400) and removes nothing', async (id) => {
    seed()
    const before = docsOf(`${GROUP}-csv-templates`).size
    expect((await as(EDITOR, 'delete', `/app/${GROUP}/csv-templates/delete/${id}`)).status).toBe(400)
    expect(docsOf(`${GROUP}-csv-templates`).size).toBe(before)
  })

  it('read answers 404 for a template that does not exist', async () => {
    const res = await as(READER, 'get', `/app/${GROUP}/csv-templates/read/template-404`)
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'unknown_template' })
  })

  it('delete answers 404 for a template that does not exist', async () => {
    const res = await as(EDITOR, 'delete', `/app/${GROUP}/csv-templates/delete/template-404`)
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'unknown_template' })
  })
})

describe('updating a template (finding 49)', () => {

  const create = () => as(EDITOR, 'post', `/app/${GROUP}/csv-templates/create`).send({}).then(r => r.body)

  it('saves the editable fields', async () => {
    const t = await create()
    const res = await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`)
      .send({ _id: t._id, _rev: t._rev, title: 'Grade 3 export', formId: 'form-reading', headers: ['a', 'b'] })
    expect(res.status).toBe(200)
    const saved = docsOf(`${GROUP}-csv-templates`).get(t._id)
    expect(saved).toMatchObject({ title: 'Grade 3 export', formId: 'form-reading', headers: ['a', 'b'] })
  })

  it('refuses a _design document, which CouchDB would EVALUATE', async () => {
    // The finding. A caller with the CSV permission could previously write a design document into the
    // group's template database, map and reduce functions included.
    const res = await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`)
      .send({ _id: '_design/evil', _rev: '1-a', views: { x: { map: 'function (doc) { emit(1) }' } } })
    expect(res.status).toBe(400)
    expect(docsOf(`${GROUP}-csv-templates`).has('_design/evil')).toBe(false)
  })

  it('refuses a document id that is a path', async () => {
    const res = await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`)
      .send({ _id: '../../_users/org.couchdb.user:admin', _rev: '1-a', title: 'x' })
    expect(res.status).toBe(400)
  })

  it('refuses a body with no id at all', async () => {
    expect((await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`).send({ title: 'x' })).status).toBe(400)
  })

  it('404s on a template that does not exist, instead of creating one', async () => {
    const res = await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`)
      .send({ _id: 'template-999', _rev: '1-a', title: 'x' })
    expect(res.status).toBe(404)
    expect(docsOf(`${GROUP}-csv-templates`).has('template-999')).toBe(false)
  })

  it('discards fields that are not a caller\'s to set', async () => {
    const t = await create()
    await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`)
      .send({ _id: t._id, _rev: t._rev, title: 'ok', smuggled: 'value', headers: 'not-an-array' })
    const saved = docsOf(`${GROUP}-csv-templates`).get(t._id)
    expect(saved.smuggled).toBeUndefined()
    expect(saved.headers).toEqual([])
  })

  it('reports a stale revision as a conflict rather than overwriting', async () => {
    const t = await create()
    await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`)
      .send({ _id: t._id, _rev: t._rev, title: 'first' })
    const res = await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`)
      .send({ _id: t._id, _rev: t._rev, title: 'second' })
    expect(res.status).toBe(409)
    expect(docsOf(`${GROUP}-csv-templates`).get(t._id).title).toBe('first')
  })

  it('refuses an update with no revision, rather than silently taking the latest', async () => {
    const t = await create()
    const res = await as(EDITOR, 'put', `/app/${GROUP}/csv-templates/update`).send({ _id: t._id, title: 'x' })
    expect(res.status).toBe(409)
  })
})

describe('csv-headers (finding 48)', () => {

  const seedHeaders = (group, formId, headers) =>
    docsOf(`${group}-reporting`).set(formId, { _id: formId, columnHeaders: headers })

  it('returns the headers of a form in this group', async () => {
    seedHeaders(GROUP, 'form-reading', ['id', 'score'])
    const res = await as(READER, 'get', `/app/${GROUP}/csv-headers/form-reading`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual(['id', 'score'])
  })

  it('reads the reporting database of the group in the URL', async () => {
    seedHeaders(GROUP, 'form-reading', ['id'])
    await as(READER, 'get', `/app/${GROUP}/csv-headers/form-reading`)
    expect(requested).toHaveLength(1)
    expect(requested[0]).toContain(`${GROUP}-reporting/form-reading`)
    // The endpoint's trailing slash used to produce a double slash after the port.
    expect(requested[0]).not.toMatch(/5984\/\//)
  })

  it('answers an empty list when the form has no headers yet', async () => {
    docsOf(`${GROUP}-reporting`).set('form-new', { _id: 'form-new' })
    const res = await as(READER, 'get', `/app/${GROUP}/csv-headers/form-new`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([])
  })

  it('404s an unknown form instead of 500ing', async () => {
    // The old handler had no catch, so every miss was an internal error -- which is also what hid the
    // traversal: a 200 where everyone expected 500 was the only signal that a read had succeeded.
    expect((await as(READER, 'get', `/app/${GROUP}/csv-headers/form-nope`)).status).toBe(404)
  })

  it('refuses an encoded path traversal, and never builds a URL from it', async () => {
    // `..%2F..%2F_users%2F_all_docs` reaches the handler already decoded. This returned 200 on a
    // running server before the fix.
    const res = await as(READER, 'get', `/app/${GROUP}/csv-headers/..%2F..%2F_users%2F_all_docs`)
    expect(res.status).toBe(400)
    expect(requested).toEqual([])
  })

  it('refuses a traversal into ANOTHER group\'s reporting database', async () => {
    seedHeaders(OTHER, 'form-secret', ['their', 'columns'])
    const res = await as(READER, 'get', `/app/${GROUP}/csv-headers/..%2F..%2F${OTHER}-reporting%2Fform-secret`)
    expect(res.status).toBe(400)
    expect(res.body).not.toEqual(['their', 'columns'])
    expect(requested).toEqual([])
  })

  it('refuses a CouchDB endpoint dressed as a form id', async () => {
    for (const id of ['_all_docs', '_design%2Ffoo', '_security', '_local%2Ffoo']) {
      const res = await as(READER, 'get', `/app/${GROUP}/csv-headers/${id}`)
      expect(res.status).toBe(400)
    }
    expect(requested).toEqual([])
  })

  it('never reaches the handler for a bare dot segment, because express collapses the path first', () => {
    // `/csv-headers/.` and `/csv-headers/..` are normalised away before routing, so the route does not
    // match at all and the answer is 404. Recorded rather than asserted as a 400: the refusal is real
    // but it belongs to the router, and a test that expected 400 here would be testing express.
    return Promise.all(['.', '..'].map(async id => {
      const res = await as(READER, 'get', `/app/${GROUP}/csv-headers/${id}`)
      expect([400, 404]).toContain(res.status)
      expect(requested).toEqual([])
    }))
  })
})

describe('the gates on this family', () => {

  it('refuses an anonymous caller everywhere', async () => {
    expect((await as(null, 'get', `/app/${GROUP}/csv-templates/list`)).status).toBe(401)
    expect((await as(null, 'post', `/app/${GROUP}/csv-templates/create`).send({})).status).toBe(401)
    expect((await as(null, 'get', `/app/${GROUP}/csv-headers/form-reading`)).status).toBe(401)
  })

  it('refuses a member of another group, permission and all', async () => {
    expect((await as(STRANGER, 'get', `/app/${GROUP}/csv-templates/list`)).status).toBe(403)
    expect((await as(STRANGER, 'post', `/app/${GROUP}/csv-templates/create`).send({})).status).toBe(403)
    expect((await as(STRANGER, 'get', `/app/${GROUP}/csv-headers/form-reading`)).status).toBe(403)
  })

  it('lets a member read but not write', async () => {
    // The split the routes intend: list and read are membership, create/update/delete need the
    // permission. Asserted so a future edit cannot quietly move a write onto belongsToGroup.
    expect((await as(READER, 'get', `/app/${GROUP}/csv-templates/list`)).status).toBe(200)
    expect((await as(READER, 'post', `/app/${GROUP}/csv-templates/create`).send({})).status).toBe(403)
    expect((await as(READER, 'put', `/app/${GROUP}/csv-templates/update`).send({ _id: 'template-1', _rev: '1-a' })).status).toBe(403)
    expect((await as(READER, 'delete', `/app/${GROUP}/csv-templates/delete/template-1`)).status).toBe(403)
  })

  it('writes nothing when a gate refuses', async () => {
    await as(STRANGER, 'post', `/app/${GROUP}/csv-templates/create`).send({})
    await as(READER, 'post', `/app/${GROUP}/csv-templates/create`).send({})
    expect(stores[`${GROUP}-csv-templates`]).toBeUndefined()
  })
})
