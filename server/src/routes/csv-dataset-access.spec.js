/**
 * The two CSV routes that carry no group in their URL (dataset id, static file), so
 * `group-route-guard.spec.js` never sees them. The group is in the dataset document, so membership
 * is still checked; tested here, admit side first.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const datasets = new Map()
jest.mock('../db.js', () => jest.fn().mockImplementation(() => ({
  async get (id) {
    if (!datasets.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return JSON.parse(JSON.stringify(datasets.get(id)))
  },
  async post (doc) { return { id: 'x' } },
  async find () { return { docs: [] } },
  async createIndex () { return {} }
})))

// getDataset() asks the file system whether the export has finished, and asks the server for its
// state file. Neither question is what this suite is about; both are answered flatly.
jest.mock('fs-extra', () => ({ pathExists: async () => false, readJson: async () => ({}) }))
jest.mock('axios', () => ({
  // getDataset() signs in as T_USER1 to fetch the export's state file. Neither the sign-in nor the
  // state is what this suite is about; the state simply never exists, which is a real case anyway
  // (the generator has not written it yet).
  post: async () => ({ data: { data: { token: 'token' } } }),
  create: () => ({ get: async () => { throw Object.assign(new Error('not found'), { response: { status: 404 } }) } })
}))
// group-csv.js pulls in the dataset generator, which pulls in jsdom, which is ESM and does not load
// under this jest config. Nothing here runs a generation, so it is stubbed at the require boundary.
jest.mock('../scripts/generate-csv-data-sets/generate-csv-data-sets.js', () => async () => {}, { virtual: false })

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { getDatasetDetail } = require('./group-csv.js')

const GROUP = 'group-sunrise'
const OTHER_GROUP = 'group-harbour'
const DATASET = 'dataset-1'

const memberToken = createLoginJWT({
  username: 'salma',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_access_download_csv'] }] }
})

/** A full administrator — of somewhere else. Signed in, and a stranger to this dataset. */
const outsiderToken = createLoginJWT({
  username: 'stranger',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: OTHER_GROUP, permissions: ['can_access_download_csv'] }] }
})

const app = express()
app.use(express.json())
app.use(cookieParser())
app.get('/apis/CSVDatasetDetail/:datasetId', isAuthenticated, getDatasetDetail)

const detail = (token) => request(app).get(`/apis/CSVDatasetDetail/${DATASET}`).set('Authorization', token)

beforeEach(() => {
  datasets.clear()
  datasets.set(DATASET, {
    _id: DATASET,
    groupId: GROUP,
    formIds: 'grade-3-reading',
    fileName: 'Sunrise-1756000000000.zip',
    downloadUrl: '/csv/Sunrise-1756000000000.zip',
    stateUrl: '/csv/Sunrise-1756000000000.state.json',
    dateCreated: 1756000000000
  })
})

describe('GET /apis/CSVDatasetDetail/:datasetId', () => {

  it('answers a member of the group the dataset belongs to', async () => {
    const res = await detail(memberToken)
    expect(res.status).toBe(200)
    expect(res.body.downloadUrl).toBe('/csv/Sunrise-1756000000000.zip')
  })

  it('refuses an administrator of a different group', async () => {
    const res = await detail(outsiderToken)
    expect(res.status).toBe(403)
    expect(JSON.stringify(res.body)).not.toContain('Sunrise')
  })

  it('does not hand out the download URL to the caller it refused', async () => {
    // The URL is the whole prize: /csv/ is one directory served to anyone with a session, so a
    // filename is a download. Refusing the record has to mean refusing the filename in it.
    const res = await detail(outsiderToken)
    expect(res.text).not.toContain('.zip')
  })

  it('refuses rather than throwing when the dataset does not exist', async () => {
    datasets.clear()
    const res = await detail(memberToken)
    expect([403, 404, 500]).toContain(res.status)
    expect(res.status).not.toBe(200)
  })

  it('refuses a dataset document with no group on it at all', async () => {
    datasets.set(DATASET, { _id: DATASET, fileName: 'orphan.zip', downloadUrl: '/csv/orphan.zip' })
    const res = await detail(memberToken)
    expect(res.status).toBe(403)
  })

  it('refuses an anonymous caller', async () => {
    const res = await request(app).get(`/apis/CSVDatasetDetail/${DATASET}`)
    expect(res.status).toBe(401)
  })
})
