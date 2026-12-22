/**
 * Each group-doc writer changes one part: a 409 is retried on the fresh copy (the other writer's
 * change survives), and a save that finally fails is reported, never answered with success.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('child_process', () => ({
  exec: (cmd, cb) => { if (cb) cb(null, { stdout: '', stderr: '' }) },
  execFile: (file, args, options, cb) => {
    if (typeof options === 'function') { cb = options }
    if (cb) cb(null, { stdout: '', stderr: '' })
  }
}))
jest.mock('fs-extra', () => ({
  readFile: async () => JSON.stringify({ packageName: 'org.rti.tangerine', appName: 'Tangerine' }),
  remove: async () => {},
  appendFile: async () => {}
}))

const GROUP = 'group-sunrise'
const store = new Map()
/** Before the NEXT put on the groups db, another writer saves this change first (one conflict). */
let concurrentWrite = null
/** When true every put conflicts, as if the document never stops changing. */
let alwaysConflict = false
let puts = 0

const conflict = () => Object.assign(new Error('Document update conflict.'), { status: 409, name: 'conflict' })

jest.mock('./db.js', () => jest.fn().mockImplementation(() => ({
  async get (id) {
    if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return JSON.parse(JSON.stringify(store.get(id)))
  },
  async put (doc) {
    puts++
    const current = store.get(doc._id)
    if (alwaysConflict) throw conflict()
    if (concurrentWrite) {
      const other = concurrentWrite
      concurrentWrite = null
      store.set(doc._id, { ...other(JSON.parse(JSON.stringify(current))), _rev: String(Number(current._rev) + 1) })
      throw conflict()
    }
    if (current && current._rev !== doc._rev) throw conflict()
    store.set(doc._id, { ...JSON.parse(JSON.stringify(doc)), _rev: String(Number(doc._rev || 0) + 1) })
    return { ok: true }
  },
  async post (doc) { return this.put(doc) },
  async allDocs () { return { rows: [] } }
})))

const { publishSurvey, unpublishSurvey } = require('./online-survey.js')
const { releasePWA } = require('./releases.js')
const { addRoleToGroup, updateRoleInGroup } = require('./auth.js')

const FORM = 'form-household'
const KEY = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'

function fakeRes () {
  const res = { statusCode: 200, body: undefined }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}

const otherWriterAddsRelease = (doc) => ({ ...doc, releases: [...(doc.releases || []), { buildId: 'from-elsewhere' }] })
const otherWriterAddsRole = (doc) => ({ ...doc, roles: [...(doc.roles || []), { role: 'Elsewhere', permissions: [] }] })

beforeEach(() => {
  store.clear()
  store.set(GROUP, {
    _id: GROUP,
    _rev: '1',
    label: 'Sunrise',
    roles: [{ role: 'Admin', permissions: ['can_access_data'] }],
    releases: [],
    onlineSurveys: [{ formId: FORM, published: true, uploadKey: KEY, locked: false }]
  })
  concurrentWrite = null
  alwaysConflict = false
  puts = 0
})

describe('publishSurvey', () => {
  const req = () => ({ params: { groupId: GROUP, formId: 'form-new' }, body: {}, user: { name: 'admin' } })

  it('retries on a concurrent save and keeps the other writer\'s change', async () => {
    concurrentWrite = otherWriterAddsRelease
    const res = fakeRes()
    await publishSurvey(req(), res)
    expect(res.statusCode).toBe(200)
    const doc = store.get(GROUP)
    expect(doc.onlineSurveys.find(s => s.formId === 'form-new').published).toBe(true)
    expect(doc.releases).toEqual([{ buildId: 'from-elsewhere' }])
  })

  it('reports failure when the save never lands', async () => {
    alwaysConflict = true
    const res = fakeRes()
    await publishSurvey(req(), res)
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
  })
})

describe('unpublishSurvey', () => {
  const req = () => ({ params: { groupId: GROUP, formId: FORM }, body: {}, user: { name: 'admin' } })

  it('removes the upload key, retrying on a concurrent save', async () => {
    concurrentWrite = otherWriterAddsRelease
    const res = fakeRes()
    await unpublishSurvey(req(), res)
    expect(res.statusCode).toBe(200)
    const survey = store.get(GROUP).onlineSurveys.find(s => s.formId === FORM)
    expect(survey.published).toBe(false)
    expect(survey.uploadKey).toBeUndefined()
    expect(store.get(GROUP).releases).toEqual([{ buildId: 'from-elsewhere' }])
  })

  it('does NOT say "unpublished" when the save failed and the key is still valid', async () => {
    alwaysConflict = true
    const res = fakeRes()
    await unpublishSurvey(req(), res)
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
    expect(store.get(GROUP).onlineSurveys[0].uploadKey).toBe(KEY)
  })

  it('refuses a form that was never published instead of writing a stray entry', async () => {
    const res = fakeRes()
    await unpublishSurvey({ params: { groupId: GROUP, formId: 'form-unknown' }, body: {}, user: { name: 'admin' } }, res)
    expect(res.statusCode).toBe(404)
    expect(store.get(GROUP).onlineSurveys).toHaveLength(1)
  })
})

describe('release history (releasePWA)', () => {
  const req = () => ({ params: { group: GROUP }, body: { releaseType: 'qa', versionTag: 'v1', buildId: 'b-123', releaseNotes: '' } })

  it('records the release, retrying on a concurrent save, and keeps the other writer\'s change', async () => {
    concurrentWrite = otherWriterAddsRole
    const res = fakeRes()
    await releasePWA(req(), res)
    expect(res.body.statusCode).toBe(200)
    const doc = store.get(GROUP)
    expect(doc.releases.map(r => r.buildId)).toEqual(['b-123'])
    expect(doc.roles.map(r => r.role)).toEqual(['Admin', 'Elsewhere'])
  })

  it('tells the editor when the history could not be saved instead of answering ok', async () => {
    alwaysConflict = true
    const res = fakeRes()
    await releasePWA(req(), res)
    expect(res.body.statusCode).not.toBe(200)
  })
})

describe('roles', () => {
  it('addRoleToGroup retries on a concurrent save and keeps the other writer\'s change', async () => {
    concurrentWrite = otherWriterAddsRelease
    const res = fakeRes()
    await addRoleToGroup({ params: { groupId: GROUP }, body: { data: { role: 'Teacher', permissions: [] } } }, res)
    expect(res.statusCode).toBe(200)
    expect(store.get(GROUP).roles.map(r => r.role)).toEqual(['Admin', 'Teacher'])
    expect(store.get(GROUP).releases).toEqual([{ buildId: 'from-elsewhere' }])
  })

  it('addRoleToGroup still answers 409 for a role that already exists', async () => {
    const res = fakeRes()
    await addRoleToGroup({ params: { groupId: GROUP }, body: { data: { role: 'Admin', permissions: [] } } }, res)
    expect(res.statusCode).toBe(409)
  })

  it('updateRoleInGroup retries on a concurrent save and changes only that role', async () => {
    concurrentWrite = otherWriterAddsRelease
    const res = fakeRes()
    await updateRoleInGroup({ params: { groupId: GROUP }, body: { role: 'Admin', permissions: ['can_access_forms'] } }, res)
    expect(res.statusCode).toBe(200)
    expect(store.get(GROUP).roles).toEqual([{ role: 'Admin', permissions: ['can_access_forms'] }])
    expect(store.get(GROUP).releases).toEqual([{ buildId: 'from-elsewhere' }])
  })

  it('updateRoleInGroup keeps roles a list and refuses a role that does not exist', async () => {
    // It used to write `roles = {role, permissions}` (an object) on an empty list, and `roles[-1]`
    // for an unknown role.
    const res = fakeRes()
    await updateRoleInGroup({ params: { groupId: GROUP }, body: { role: 'Ghost', permissions: [] } }, res)
    expect(res.statusCode).toBe(404)
    expect(Array.isArray(store.get(GROUP).roles)).toBe(true)
    expect(store.get(GROUP).roles).toHaveLength(1)
  })

  it('updateRoleInGroup reports a save that never lands', async () => {
    alwaysConflict = true
    const res = fakeRes()
    await updateRoleInGroup({ params: { groupId: GROUP }, body: { role: 'Admin', permissions: [] } }, res)
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
  })
})
