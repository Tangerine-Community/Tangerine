/**
 * Run-5 #6: GroupResponsesService is the one place that reads a group's responses. These are the reads
 * the old Express routes did (routes/group-responses*.js, group-response-variable-value.js), with the same
 * behaviour, keyed by `<dbName>/<docId>` so a cross-group read would show.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('../../../scripts/update-group-search-index.js', () => ({ updateGroupSearchIndex: async () => {} }))
jest.mock('../../../scripts/update-group-archived-index.js', () => ({ updateGroupArchivedIndex: async () => {} }))
jest.mock('../../../modules/index.js', () => () => ({}))
jest.mock('../../../db', () => function DB () { return {} })

const fs = require('fs-extra')
const { GroupResponsesService } = require('./group-responses.service')

const G = 'group-a'
let docs
let calls
const dbFor = (dbName) => ({
  async get (id) {
    const d = docs.get(`${dbName}/${id}`)
    if (!d) throw Object.assign(new Error('missing'), { status: 404 })
    return d
  },
  async query (view, options) { calls.push({ dbName, view, options }); return { rows: [{ doc: { _id: 'r1', collection: 'TangyFormResponse' } }, { doc: { _id: 'f', collection: 'other' } }] } },
  async allDocs (options) { calls.push({ dbName, view: '_all_docs', options }); return { rows: [{ doc: { _id: 'abc1', collection: 'TangyFormResponse' } }, { doc: { _id: 'abc-x', collection: 'TangyForm' } }] } },
})
const service = new GroupResponsesService({ instantiate: dbFor })
beforeEach(() => { docs = new Map(); calls = [] })

describe('responses (the editor Responses list)', () => {
  test('lists newest first from responsesByStartUnixTime with no key, responses only', async () => {
    const out = await service.responses(G, { limit: '10', skip: '20' })
    expect(calls).toEqual([{ dbName: G, view: 'responsesByStartUnixTime', options: { include_docs: true, limit: 10, skip: 20, descending: true } }])
    expect(out.map(d => d._id)).toEqual(['r1'])
  })
  test('with id: an id-prefix search over this group only, responses only', async () => {
    const out = await service.responses(G, { id: 'abc' })
    expect(calls).toEqual([{ dbName: G, view: '_all_docs', options: { include_docs: true, startkey: 'abc', endkey: 'abc￰' } }])
    expect(out.map(d => d._id)).toEqual(['abc1'])
  })
})

describe('byFormId and byMonthAndFormId', () => {
  test('byFormId reads responsesByFormId keyed on the form', async () => {
    await service.byFormId(G, 'form-1', '5', '2')
    expect(calls).toEqual([{ dbName: G, view: 'responsesByFormId', options: { key: 'form-1', include_docs: true, limit: 5, skip: 2 } }])
  })
  test('byMonthAndFormId returns the raw view result (the dashboard reads rows)', async () => {
    const out = await service.byMonthAndFormId(G, '2026-11-form-1')
    expect(calls).toEqual([{ dbName: G, view: 'responsesByMonthAndFormId', options: { key: '2026-11-form-1', include_docs: true } }])
    expect(out.rows).toHaveLength(2)
  })
})

describe('variableValue', () => {
  const put = (inputs) => docs.set(`${G}/r1`, { _id: 'r1', items: [{ inputs }] })
  const dir = `/tangerine/client/content/groups/${G}/client-uploads/`
  let asked
  let present
  beforeEach(() => {
    asked = []
    present = new Set()
    jest.spyOn(fs, 'existsSync').mockImplementation(p => { asked.push(String(p)); return present.has(String(p)) })
  })
  afterEach(() => jest.restoreAllMocks())

  test('typed text is text/plain, never a page (#33)', async () => {
    put([{ name: 'v', value: '<script>alert(1)</script>' }])
    expect(await service.variableValue(G, 'r1', 'v')).toEqual({ type: 'text/plain', body: '<script>alert(1)</script>' })
  })
  test('a stored jpeg is an image (admit case)', async () => {
    put([{ name: 'v', value: 'data:image/jpeg;base64,' + Buffer.from('JPEG').toString('base64') }])
    const out = await service.variableValue(G, 'r1', 'v')
    expect(out.type).toBe('jpeg')
    expect(out.body.toString()).toBe('JPEG')
  })
  test('audio/webm is looked up as .weba, then .m4a', async () => {
    put([{ name: 'a', value: 'blob:https://x/1', dataType: 'audio/webm' }])
    expect(await service.variableValue(G, 'r1', 'a')).toEqual({ notFound: true })
    expect(asked).toEqual([dir + 'a_r1.weba', dir + 'a_r1.m4a'])
  })
  test('?part=2 is the second part; anything not a whole number is part 1', async () => {
    put([{ name: 'bg', value: 'blob:https://x/1', dataType: 'audio/webm' }])
    await service.variableValue(G, 'r1', 'bg', '2')
    await service.variableValue(G, 'r1', 'bg', '../../x')
    expect(asked).toEqual([dir + 'bg_r1_p2.weba', dir + 'bg_r1_p2.m4a', dir + 'bg_r1.weba', dir + 'bg_r1.m4a'])
  })
  test('a background recording saved before its answer still finds its file', async () => {
    put([{ name: 'bg', value: '', dataType: 'audio/webm', recordingPart: 2 }])
    await service.variableValue(G, 'r1', 'bg', '2')
    expect(asked).toEqual([dir + 'bg_r1_p2.weba', dir + 'bg_r1_p2.m4a'])
  })
  test('video is .webm, Safari .mp4 is the fallback, .webm wins when both exist', async () => {
    put([{ name: 'v', value: 'blob:https://x/1', dataType: 'video' }])
    present.add(dir + 'v_r1.mp4')
    expect(await service.variableValue(G, 'r1', 'v')).toEqual({ type: 'video/mp4', filePath: dir + 'v_r1.mp4' })
    present.add(dir + 'v_r1.webm')
    expect(await service.variableValue(G, 'r1', 'v')).toEqual({ type: 'webm', filePath: dir + 'v_r1.webm' })
  })
  test('an input name that climbs out of the uploads folder is never looked up', async () => {
    put([{ name: '../../etc/passwd', value: 'blob:https://x/1', dataType: 'video' }])
    expect(await service.variableValue(G, 'r1', '../../etc/passwd')).toEqual({ notFound: true })
    expect(asked).toEqual([])
  })
  test('a response of another group is not read', async () => {
    docs.set('group-b/r1', { _id: 'r1', items: [{ inputs: [{ name: 'v', value: 'secret' }] }] })
    await expect(service.variableValue(G, 'r1', 'v')).rejects.toMatchObject({ status: 404 })
  })
})
