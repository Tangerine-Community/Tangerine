/**
 * The `/csv/` gate resolves a file's owning group through the `byFile` view (never the file system) and runs the
 * generation routes' permission test. The mock evaluates the real `byFile` map function; admit cases come first.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

const docs = new Map()
let failQueries = false
jest.mock('../db.js', () => jest.fn().mockImplementation(() => ({
  async get (id) {
    if (!docs.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return JSON.parse(JSON.stringify(docs.get(id)))
  },
  async put (doc) {
    const prev = docs.get(doc._id)
    if (prev && prev._rev !== doc._rev) { const e = new Error('conflict'); e.status = 409; throw e }
    const _rev = String(Number((prev && prev._rev) || 0) + 1)
    docs.set(doc._id, { ...JSON.parse(JSON.stringify(doc)), _rev })
    return { ok: true, id: doc._id, rev: _rev }
  },
  async query (view, { key }) {
    if (failQueries) { throw new Error('couch down') }
    const [ddoc, name] = view.split('/')
    const design = docs.get(`_design/${ddoc}`)
    if (!design) { const e = new Error('missing design'); e.status = 404; throw e }
    const rows = []
    // eslint-disable-next-line no-new-func
    const map = new Function('emit', `return (${design.views[name].map})`)
    for (const doc of docs.values()) {
      if (doc._id.startsWith('_design/')) { continue }
      map((k, value) => { if (k === key) { rows.push({ id: doc._id, key: k, value }) } })(doc)
    }
    return { rows }
  }
})))

const fs = require('fs')
const os = require('os')
const path = require('path')
const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const csvDownloadGate = require('../middleware/csv-download-gate.js')
const { addCsvFiles, BY_FILE_VIEW } = require('../util/csv-files.js')

const GROUP = 'group-sunrise'
const OTHER_GROUP = 'group-harbour'
const ZIP = 'Sunrise-1756000000000.zip'
const ZIP_STATE = 'Sunrise-1756000000000.state.json'
const FORM_CSV = 'Sunrise-Reading-1756000000100.csv'
const SINGLE_CSV = 'Sunrise-Maths-1756000000200.csv'
const ACCENTED = 'Écoles_Sunrise-1756000000300.zip'
const ALL_ZIP = 'monthly.zip'
const UNRECORDED = 'Sunrise-1700000000000.zip'

const token = (username, groupPermissions) =>
  createLoginJWT({ username, permissions: { sitewidePermissions: [], groupPermissions } })
const member = token('salma', [{ groupName: GROUP, permissions: ['can_access_download_csv'] }])
const memberWithoutCsv = token('amir', [{ groupName: GROUP, permissions: ['can_access_data'] }])
const otherGroupAdmin = token('stranger', [{ groupName: OTHER_GROUP, permissions: ['can_access_download_csv'] }])
// What online-survey.js signs for an access-code login: a valid session with no permissions at all.
const onlineSurvey = createLoginJWT({ username: 'A1B2C3', permissions: { groupPermissions: [], sitewidePermissions: [] }, userProfileId: 'p1' })
let siteAdmin

let dir
let app
beforeAll(() => {
  process.env.T_USER1 = 'user1'
  siteAdmin = token('user1', [])
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-gate-'))
  for (const name of [ZIP, ZIP_STATE, FORM_CSV, SINGLE_CSV, ACCENTED, ALL_ZIP, UNRECORDED]) {
    fs.writeFileSync(path.join(dir, name), name.endsWith(".json") ? JSON.stringify({ contents: name }) : `contents of ${name}`)
  }
  app = express()
  app.use(cookieParser())
  app.use('/csv/', isAuthenticated, csvDownloadGate, express.static(dir))
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

beforeEach(() => {
  failQueries = false
  docs.clear()
  docs.set('dataset-1', { _id: 'dataset-1', groupId: GROUP, fileName: ZIP, files: [ZIP, ZIP_STATE, FORM_CSV], dateCreated: 1 })
  docs.set('single-1', { _id: 'single-1', type: 'csv', groupId: GROUP, files: [SINGLE_CSV], dateCreated: 2 })
  docs.set('dataset-2', { _id: 'dataset-2', groupId: GROUP, fileName: ACCENTED, files: [ACCENTED], dateCreated: 3 })
  docs.set('all-1', { _id: 'all-1', type: 'csv-all-groups', allGroups: true, files: [ALL_ZIP], dateCreated: 4 })
})

const get = (name, auth) => {
  const req = request(app).get(`/csv/${name}`)
  return auth ? req.set('Authorization', auth) : req
}

describe('/csv/ download gate: admits', () => {
  it('a member holding can_access_download_csv gets the dataset zip', async () => {
    const res = await get(ZIP, member)
    expect(res.status).toBe(200)
    expect(res.text).toBe(`contents of ${ZIP}`)
  })
  it('the dataset state file, so export progress polling works', async () => {
    expect((await get(ZIP_STATE, member)).status).toBe(200)
  })
  it('a per-form CSV listed in the dataset doc', async () => {
    expect((await get(FORM_CSV, member)).status).toBe(200)
  })
  it('a single-form export (type csv doc)', async () => {
    expect((await get(SINGLE_CSV, member)).status).toBe(200)
  })
  it('a file name with accents, sent percent-encoded as a browser does', async () => {
    const res = await get(encodeURIComponent(ACCENTED), member)
    expect(res.status).toBe(200)
    expect(res.text).toBe(`contents of ${ACCENTED}`)
  })
  it('the site admin, for a group file and for an all-groups file', async () => {
    expect((await get(ZIP, siteAdmin)).status).toBe(200)
    expect((await get(ALL_ZIP, siteAdmin)).status).toBe(200)
  })
})

describe('/csv/ download gate: refuses', () => {
  it('an admin of another group', async () => {
    const res = await get(ZIP, otherGroupAdmin)
    expect(res.status).toBe(403)
    expect(res.text).not.toContain('contents of')
  })
  it('a member of the group without can_access_download_csv', async () => {
    expect((await get(FORM_CSV, memberWithoutCsv)).status).toBe(403)
  })
  it('an online-survey access-code session', async () => {
    expect((await get(SINGLE_CSV, onlineSurvey)).status).toBe(403)
  })
  it('a group member asking for an all-groups export', async () => {
    expect((await get(ALL_ZIP, member)).status).toBe(403)
  })
  it('a file that exists on disk but is in no csv_datasets doc, even for the site admin', async () => {
    expect((await get(UNRECORDED, member)).status).toBe(404)
    expect((await get(UNRECORDED, siteAdmin)).status).toBe(404)
  })
  it('a name with an encoded slash or dot-dot segment', async () => {
    for (const name of ['..%2F..%2Fetc%2Fpasswd', 'a..b.csv', 'a%2Fb.csv', 'a%5Cb.csv']) {
      const res = await get(name, siteAdmin)
      expect([name, res.status]).toEqual([name, 400])
    }
  })
  it('a name that is not valid percent-encoding', async () => {
    expect((await get('%E0%A4%A.csv', member)).status).toBe(400)
  })
  it('the directory itself', async () => {
    expect((await get('', siteAdmin)).status).toBe(404)
  })
  it('fails closed when the lookup throws', async () => {
    failQueries = true
    const res = await get(ZIP, member)
    expect(res.status).toBe(503)
    expect(res.text).not.toContain('contents of')
  })
  it('a file claimed by two groups unless the caller may download from both', async () => {
    docs.set('dataset-x', { _id: 'dataset-x', groupId: OTHER_GROUP, files: [ZIP] })
    expect((await get(ZIP, member)).status).toBe(403)
  })
  it('an anonymous caller', async () => {
    expect((await get(ZIP)).status).toBe(401)
  })
})

describe('addCsvFiles', () => {
  it('adds names to the doc that owns the given file, once', async () => {
    expect(await addCsvFiles(ZIP, ['Sunrise-Writing-1.csv', 'Sunrise-Writing-1.state.json', FORM_CSV])).toBe(true)
    expect(docs.get('dataset-1').files).toEqual([ZIP, ZIP_STATE, FORM_CSV, 'Sunrise-Writing-1.csv', 'Sunrise-Writing-1.state.json'])
    expect((await get('Sunrise-Writing-1.csv', member)).status).toBe(404) // not on disk; the gate let it through
  })
  it('returns false and writes nothing when no doc owns the file', async () => {
    expect(await addCsvFiles(UNRECORDED, ['x.csv'])).toBe(false)
    expect([...docs.values()].some(d => (d.files || []).includes('x.csv'))).toBe(false)
  })
  it('a file another writer added in between is kept (conflict, then retry on the fresh copy)', async () => {
    const DbClass = require('../db.js')
    const db = DbClass.mock.results[0].value
    const put = db.put
    let fired = false
    db.put = async (doc) => {
      if (!fired && doc._id === 'dataset-1') {
        fired = true
        const d = docs.get('dataset-1')
        docs.set('dataset-1', { ...d, files: [...d.files, 'other-writer.csv'], _rev: String(Number(d._rev || 0) + 1) })
      }
      return put.call(db, doc)
    }
    try {
      expect(await addCsvFiles(ZIP, ['mine.csv'])).toBe(true)
    } finally { db.put = put }
    expect(docs.get('dataset-1').files).toEqual(expect.arrayContaining(['other-writer.csv', 'mine.csv']))
  })
  it('the view is installed as _design/byFile', async () => {
    await addCsvFiles(ZIP, [])
    expect(docs.get(BY_FILE_VIEW._id).views.byFile.map).toBe(BY_FILE_VIEW.views.byFile.map)
  })
})

describe('express-app.js', () => {
  it('puts the gate between the session check and the static file server', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    expect(src).toMatch(/app\.use\('\/csv\/', isAuthenticated, csvDownloadGate, express\.static\('\/csv\/'\)\)/)
    expect(src).toMatch(/const csvDownloadGate = require\('\.\/middleware\/csv-download-gate\.js'\)/)
    expect(src.match(/express\.static\('\/csv\/'\)/g)).toHaveLength(1)
  })
})
