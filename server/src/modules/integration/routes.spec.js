/**
 * The integration module's read-only, destination-only status route (what the editor screen reads).
 * It discloses only a group id and a field list; authoring needs the dual-group check tested below.
 */

const express = require('express')
const request = require('supertest')

jest.mock('../../db.js', () => function FakeDB (name, options) {
  global.__integrationDbOptions = Object.assign({}, global.__integrationDbOptions, { [name]: options })
  return {
    get: async (id) => {
      const doc = (global.__integrationDocs || {})[`${name}/${id}`]
      // Keyed by `<dbName>/<docId>`: keyed by document id alone a mock cannot detect a read of the
      // WRONG database, which is exactly what this route must get right.
      if (!doc) { const e = new Error('missing'); e.status = 404; throw e }
      return doc
    },
    put: async (doc) => {
      global.__integrationWrites = (global.__integrationWrites || []).concat([{ db: name, doc }])
      return { ok: true, id: doc._id, rev: '3-new' }
    },
    // Honours range, order, skip and limit, because the dead-letter listing PAGES -- a mock that
    // ignored them would let a route with no paging at all pass every paging test.
    allDocs: async (options = {}) => {
      if (global.__integrationDbMissing === name) { const e = new Error('no_db_file'); e.status = 404; throw e }
      let rows = Object.entries(global.__integrationDocs || {})
        .filter(([key]) => key.startsWith(`${name}/`))
        .map(([, doc]) => ({ id: doc._id, doc }))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      if (options.descending) rows.reverse()
      const low = options.descending ? options.endkey : options.startkey
      const high = options.descending ? options.startkey : options.endkey
      if (low !== undefined) rows = rows.filter(row => row.id >= low)
      if (high !== undefined) rows = rows.filter(row => row.id <= high)
      if (options.skip) rows = rows.slice(options.skip)
      if (options.limit !== undefined) rows = rows.slice(0, options.limit)
      return { rows }
    }
  }
})

jest.mock('tangy-log', () => ({ log: { info () {}, error () {}, warn () {} }, clog () {} }))
jest.mock('../../middleware/is-authenticated.js', () => (req, res, next) => {
  req.user = global.__integrationUser
  next()
})

const routes = require('./routes.js')

const GROUP = 'group-dest'
const member = (permissions) => ({
  name: 'someone',
  memberships: [GROUP],
  groupPermissions: [{ groupName: GROUP, permissions }]
})

const app = () => {
  const server = express()
  routes.register(server, { isEnabled: async () => true })
  return server
}

describe('integration module gate', () => {
  beforeEach(() => {
    global.__integrationDbMissing = null
    global.__integrationUser = member(['can_read_integration'])
    global.__integrationDocs = {}
  })

  it('refuses with 404 when integration is off for the group', async () => {
    const asked = []
    const server = express()
    routes.register(server, { isEnabled: async (g) => { asked.push(g); return false } })
    const res = await request(server).get(`/api/${GROUP}/integration/status`)
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ ok: false, code: 'NOT_FOUND', message: 'integration is not enabled for this group' })
    expect(asked).toEqual([GROUP])
  })

  it('passes the request on when integration is on for the group', async () => {
    const server = express()
    routes.register(server, { isEnabled: async () => true })
    const res = await request(server).get(`/api/${GROUP}/integration/status`)
    expect(res.status).not.toBe(404)
  })
})

describe('GET /api/:group/integration/status', () => {

  beforeEach(() => {
    global.__integrationDbMissing = null
    global.__integrationUser = member(['can_read_integration'])
    global.__integrationDocs = {
      [`${GROUP}/integration-pipeline`]: {
        _id: 'integration-pipeline',
        type: 'integration-pipeline-marker',
        locations: { levels: ['Region', 'School'], nodesByLevel: { Region: ['R1'], School: ['S1'] } }
      },
      [`${GROUP}-integration/integration-pipeline:coach-school-digest`]: {
        _id: 'integration-pipeline:coach-school-digest',
        type: 'integration-pipeline',
        enabled: true,
        correlate: { by: 'location', levels: ['School'] }
      },
      [`${GROUP}-integration/something-else`]: { _id: 'something-else', type: 'note' }
    }
  })

  it('returns the marker and the pipeline definitions to a reader', async () => {
    // THE ADMIT CASE. A gate that refuses everyone passes every refusal test ever written.
    const response = await request(app()).get(`/api/${GROUP}/integration/status`)
    expect(response.status).toBe(200)
    expect(response.body.pipelines.map(p => p._id)).toEqual(['integration-pipeline:coach-school-digest'])
    expect(response.body.marker.locations.levels).toEqual(['Region', 'School'])
    // Non-pipeline documents in the definitions database are not config and must not be shown as it.
    expect(response.body.pipelines).toHaveLength(1)
  })

  it('refuses a group member who holds neither integration permission', async () => {
    global.__integrationUser = member(['can_access_data'])
    expect((await request(app()).get(`/api/${GROUP}/integration/status`)).status).toBe(403)
  })

  it('refuses a member of ANOTHER group', async () => {
    global.__integrationUser = {
      name: 'outsider', memberships: ['group-other'],
      groupPermissions: [{ groupName: 'group-other', permissions: ['can_read_integration'] }]
    }
    expect((await request(app()).get(`/api/${GROUP}/integration/status`)).status).toBe(403)
  })

  it('admits a configurer too -- the write permission implies the read', async () => {
    global.__integrationUser = member(['can_configure_integration'])
    expect((await request(app()).get(`/api/${GROUP}/integration/status`)).status).toBe(200)
  })

  it('does not CREATE the definitions database by reading it', async () => {
    // PouchDB creates a database on first use. A read route that auto-creates leaves a plausible,
    // empty, unreconciled database behind for every typo'd group id -- the hazard the plan names
    // under `skip_setup`.
    await request(app()).get(`/api/${GROUP}/integration/status`)
    expect((global.__integrationDbOptions[`${GROUP}-integration`] || {}).skip_setup).toBe(true)
  })

  it('reports an ABSENT definitions database rather than 500ing', async () => {
    // The `<groupId>-integration` database is created when the module is enabled. A group enabled
    // before that shipped has none, and "no pipelines" is the honest answer -- but it must be
    // distinguishable from "a pipeline exists and I could not read it".
    global.__integrationDbMissing = `${GROUP}-integration`
    const response = await request(app()).get(`/api/${GROUP}/integration/status`)
    expect(response.status).toBe(200)
    expect(response.body.pipelines).toEqual([])
    expect(response.body.definitionsDb).toBe('absent')
  })
})

/**
 * The authoring half: a write needs `can_configure_integration` on the destination and `can_access_data`
 * on the source named in the body (checked in the handler; `permitOnGroupIf` only sees the route's group).
 * Both the refuse and admit cases are asserted.
 */
describe('PUT/DELETE /api/:group/integration/pipelines/:id', () => {

  const SOURCE = 'group-source'
  const both = (destPermissions, sourcePermissions) => ({
    name: 'author',
    memberships: [GROUP, SOURCE],
    groupPermissions: [
      { groupName: GROUP, permissions: destPermissions },
      { groupName: SOURCE, permissions: sourcePermissions }
    ]
  })

  const definition = (overrides) => Object.assign({
    source: { groupId: SOURCE },
    destination: { groupId: GROUP, formId: 'integration-digest' },
    correlate: { by: 'location', levels: ['School'] },
    inputs: [{ id: 'evals', match: { 'form.id': 'evaluation' }, aggregate: [{ fn: 'count', as: 'n' }] }]
  }, overrides)

  const put = (body, id = 'coach-school-digest') =>
    request(app()).put(`/api/${GROUP}/integration/pipelines/${id}`).send(body)

  beforeEach(() => {
    global.__integrationWrites = []
    global.__integrationDbMissing = null
    global.__integrationDocs = {}
    global.__integrationUser = both(['can_configure_integration'], ['can_access_data'])
  })

  it('ADMITS a caller who holds both permissions, and writes the definition', async () => {
    // THE ADMIT CASE.
    const response = await put(definition())
    expect(response.status).toBe(200)
    const written = global.__integrationWrites[0]
    expect(written.db).toBe(`${GROUP}-integration`)
    expect(written.doc._id).toBe('integration-pipeline:coach-school-digest')
    expect(written.doc.type).toBe('integration-pipeline')
    expect(written.doc.source.groupId).toBe(SOURCE)
  })

  /**
   * The route must set `id` on the definition: the worker stamps it on dead letters and the digest
   * `slotKey` uses it to tell pipelines apart (otherwise pipelineId is undefined).
   */
  it('sets `id` from the ROUTE, not the body', async () => {
    expect((await put(definition())).status).toBe(200)
    expect(global.__integrationWrites[0].doc.id).toBe('coach-school-digest')
  })

  it('sets `id` even when the body carries none', async () => {
    const body = definition()
    delete body.id
    expect((await put(body, 'weekly-rollup')).status).toBe(200)
    expect(global.__integrationWrites[0].doc.id).toBe('weekly-rollup')
  })

  // A body naming something else would let `id` and `_id` disagree, and `_id` is what DELETE
  // addresses. The route parameter is the one authoritative name.
  it('OVERRIDES a body `id` that disagrees with the route', async () => {
    const response = await put(definition({ id: 'somebody-elses-pipeline' }))
    expect(response.status).toBe(200)
    const doc = global.__integrationWrites[0].doc
    expect(doc.id).toBe('coach-school-digest')
    expect(doc._id).toBe('integration-pipeline:coach-school-digest')
  })

  it('refuses a caller who holds the DESTINATION permission but no source access', async () => {
    global.__integrationUser = both(['can_configure_integration'], ['can_view_roster'])
    expect((await put(definition())).status).toBe(403)
    expect(global.__integrationWrites).toEqual([])
  })

  it('refuses a caller who holds SOURCE access but cannot configure the destination', async () => {
    global.__integrationUser = both(['can_read_integration'], ['can_access_data'])
    expect((await put(definition())).status).toBe(403)
    expect(global.__integrationWrites).toEqual([])
  })

  it('refuses a caller who is not a member of the source group at all', async () => {
    global.__integrationUser = {
      name: 'author', memberships: [GROUP],
      groupPermissions: [{ groupName: GROUP, permissions: ['can_configure_integration'] }]
    }
    expect((await put(definition())).status).toBe(403)
    expect(global.__integrationWrites).toEqual([])
  })

  it('ADMITS the site super-admin, whose groupPermissions are EMPTY', async () => {
    // Without this bypass the screen is unusable on a fresh install: T_USER1 legitimately reaches
    // every group and holds no group permission anywhere.
    global.__integrationUser = { name: 'user1', isSuperAdmin: true, memberships: [], groupPermissions: [] }
    expect((await put(definition())).status).toBe(200)
    expect(global.__integrationWrites).toHaveLength(1)
  })

  it('refuses a definition whose destination is a DIFFERENT group than the route', async () => {
    // Otherwise the route group is the only thing gated and the body decides where the data lands.
    const response = await put(definition({ destination: { groupId: 'group-elsewhere' } }))
    expect(response.status).toBe(400)
    expect(global.__integrationWrites).toEqual([])
  })

  it('refuses a definition that names no source group', async () => {
    // Fail CLOSED: with no source there is no second group to check, and "nothing to check" must
    // never read as "the check passed".
    expect((await put(definition({ source: {} }))).status).toBe(400)
    expect(global.__integrationWrites).toEqual([])
  })

  it('refuses an output kind this worker does not implement', async () => {
    // The owner's second pipeline kind -- one that alters an input on another form -- is not built.
    // A definition asking for it must REFUSE, not be silently processed as a digest.
    const response = await put(definition({ output: { kind: 'form-input' } }))
    expect(response.status).toBe(400)
    expect(global.__integrationWrites).toEqual([])
  })

  it('accepts an explicit digest output kind', async () => {
    expect((await put(definition({ output: { kind: 'digest' } }))).status).toBe(200)
  })

  it('refuses an unsafe definition id', async () => {
    // The id is templated into a CouchDB document id. `../_security` is finding 48's exact shape.
    expect((await put(definition(), '..%2F_security')).status).toBe(400)
    expect(global.__integrationWrites).toEqual([])
  })

  /**
   * Re-labelling a pipeline must not launder access: PUT checks the stored source as well as the
   * body's source, as DELETE does.
   */
  it('refuses a PUT that re-labels a pipeline whose STORED source the caller cannot read', async () => {
    global.__integrationDocs[`${GROUP}-integration/integration-pipeline:coach-school-digest`] = {
      _id: 'integration-pipeline:coach-school-digest',
      _rev: '2-abc',
      type: 'integration-pipeline',
      source: { groupId: 'group-not-mine' }
    }
    // Full access to the source the caller NAMES, none to the one already stored.
    global.__integrationUser = both(['can_configure_integration'], ['can_access_data'])
    const response = await put(definition())
    expect(response.status).toBe(403)
    expect(global.__integrationWrites).toEqual([])
  })

  // THE ADMIT CASE: the same edit, by someone who can read the stored source too.
  it('ADMITS a PUT over a pipeline whose stored source the caller CAN read', async () => {
    global.__integrationDocs[`${GROUP}-integration/integration-pipeline:coach-school-digest`] = {
      _id: 'integration-pipeline:coach-school-digest',
      _rev: '2-abc',
      type: 'integration-pipeline',
      source: { groupId: SOURCE }
    }
    expect((await put(definition())).status).toBe(200)
    expect(global.__integrationWrites).toHaveLength(1)
  })

  // A pipeline that does not exist yet has no stored source to check, and must stay creatable.
  it('still creates a NEW pipeline, where there is no stored source to check', async () => {
    expect((await put(definition())).status).toBe(200)
    expect(global.__integrationWrites).toHaveLength(1)
  })

  it('keeps the existing _rev so a second save is an update, not a 409', async () => {
    global.__integrationDocs[`${GROUP}-integration/integration-pipeline:coach-school-digest`] = {
      _id: 'integration-pipeline:coach-school-digest', _rev: '2-abc', type: 'integration-pipeline'
    }
    await put(definition())
    expect(global.__integrationWrites[0].doc._rev).toBe('2-abc')
  })

  it('DELETE refuses without source access, and admits with it', async () => {
    global.__integrationDocs[`${GROUP}-integration/integration-pipeline:coach-school-digest`] = {
      _id: 'integration-pipeline:coach-school-digest',
      _rev: '2-abc',
      type: 'integration-pipeline',
      source: { groupId: SOURCE }
    }
    const del = () => request(app()).delete(`/api/${GROUP}/integration/pipelines/coach-school-digest`)

    global.__integrationUser = both(['can_configure_integration'], ['can_view_roster'])
    expect((await del()).status).toBe(403)
    expect(global.__integrationWrites).toEqual([])

    global.__integrationUser = both(['can_configure_integration'], ['can_access_data'])
    expect((await del()).status).toBe(200)
    expect(global.__integrationWrites[0].doc._deleted).toBe(true)
  })
})

describe('GET /api/:group/integration/dead-letters -- the review listing', () => {

  // A page of 10, newest first. Dead letters are the only record that a source document was seen and
  // refused, and until now the screen could only show a COUNT -- which tells an operator something is
  // wrong and nothing about what.
  //
  // Paged with skip/limit rather than a bookmark: at this size (tens, occasionally hundreds) skip is
  // free, and a bookmark would need the UI to carry state it otherwise does not have.
  // ponytail: skip paging; switch to a startkey bookmark if a group ever holds thousands.

  const deadLetter = (n, reason) => ({
    _id: `dead:2026-09-16T12:00:${String(n).padStart(2, '0')}.000Z:usage-${n}`,
    type: 'integration-dead-letter',
    at: `2026-09-16T12:00:${String(n).padStart(2, '0')}.000Z`,
    reason,
    docId: `usage-${n}`,
    pipelineId: 'coach-school-digest'
  })

  beforeEach(() => {
    global.__integrationDbMissing = null
    global.__integrationUser = member(['can_read_integration'])
    const docs = {}
    for (let n = 1; n <= 23; n++) {
      const doc = deadLetter(n, 'source-doc-has-no-location')
      docs[`${GROUP}-integration/${doc._id}`] = doc
    }
    // A definition lives in the same database and must never appear in this listing.
    docs[`${GROUP}-integration/integration-pipeline:coach-school-digest`] = {
      _id: 'integration-pipeline:coach-school-digest', type: 'integration-pipeline'
    }
    global.__integrationDocs = docs
  })

  it('returns TEN per page, newest first', async () => {
    const response = await request(app()).get(`/api/${GROUP}/integration/dead-letters`).expect(200)
    expect(response.body.deadLetters).toHaveLength(10)
    expect(response.body.deadLetters[0].docId).toBe('usage-23')
    expect(response.body.deadLetters[9].docId).toBe('usage-14')
    expect(response.body.hasMore).toBe(true)
    expect(response.body.skip).toBe(0)
  })

  it('pages with skip, and the LAST page says there is no more', async () => {
    const second = await request(app()).get(`/api/${GROUP}/integration/dead-letters?skip=10`).expect(200)
    expect(second.body.deadLetters[0].docId).toBe('usage-13')
    expect(second.body.hasMore).toBe(true)

    const third = await request(app()).get(`/api/${GROUP}/integration/dead-letters?skip=20`).expect(200)
    expect(third.body.deadLetters).toHaveLength(3)
    expect(third.body.hasMore).toBe(false)
  })

  it('never returns a pipeline DEFINITION, which shares the database', async () => {
    const all = await request(app()).get(`/api/${GROUP}/integration/dead-letters?limit=100`).expect(200)
    expect(all.body.deadLetters).toHaveLength(23)
    expect(all.body.deadLetters.every(d => d.type === 'integration-dead-letter')).toBe(true)
  })

  it('CAPS limit so a caller cannot ask for the whole database in one request', async () => {
    const response = await request(app()).get(`/api/${GROUP}/integration/dead-letters?limit=99999`).expect(200)
    expect(response.body.limit).toBe(100)
  })

  it('a junk limit or skip falls back to the default rather than NaN', async () => {
    const response = await request(app()).get(`/api/${GROUP}/integration/dead-letters?limit=abc&skip=-5`).expect(200)
    expect(response.body.limit).toBe(10)
    expect(response.body.skip).toBe(0)
  })

  it('reports an ABSENT database rather than failing -- a group enabled before this shipped', async () => {
    global.__integrationDbMissing = `${GROUP}-integration`
    const response = await request(app()).get(`/api/${GROUP}/integration/dead-letters`).expect(200)
    expect(response.body).toMatchObject({ deadLetters: [], definitionsDb: 'absent' })
  })

  it('REFUSES a caller with neither read nor configure permission on this group', async () => {
    global.__integrationUser = member(['can_manage_group'])
    await request(app()).get(`/api/${GROUP}/integration/dead-letters`).expect(403)
  })

  it('ADMITS a caller who holds only the configure permission -- THE ADMIT CASE', async () => {
    global.__integrationUser = member(['can_configure_integration'])
    const response = await request(app()).get(`/api/${GROUP}/integration/dead-letters`).expect(200)
    expect(response.body.deadLetters).toHaveLength(10)
  })
})
