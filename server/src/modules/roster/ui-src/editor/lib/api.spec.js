/**
 * The editor's background imports, tested against the REAL `api.js` (read as text, like file-loader.spec.js:
 * the server's jest does not transform ES modules). `fetch` and `window` are stand-ins; the poll interval is
 * shortened so a test does not wait seconds per poll.
 *
 * What these pin (owner, 2026-11-03: a long Apply showed a 500 on prod -- "say applying and keep checking"):
 * an import is sent with `background: true`, polled until done, and handed back exactly as a direct call
 * would return it -- including from an older server that answers directly.
 */
const fs = require('fs')
const path = require('path')

// The one import is the shared group-id helper; it is handed in for real rather than stubbed.
const { groupIdFromUrl } = require('../../../../../util/module-ui-helpers.js')
const IMPORT = /^import \{ groupIdFromUrl \} from '[./]+util\/module-ui-helpers\.js'\n/m
const raw = fs.readFileSync(path.join(__dirname, 'api.js'), 'utf8').replace(/\r\n/g, '\n')
if (!IMPORT.test(raw)) throw new Error('api.js no longer imports groupIdFromUrl as this harness expects')
const source = raw
  .replace(IMPORT, '')
  .replace(/^export /gm, '')
  .replace(/const POLL_MS = \d+/, 'const POLL_MS = 1')

// The editor URL of the roster screen, page segment included (a6bfc60cc).
const EDITOR_HREF = 'https://x.test/app/#/groups/group-abc/data/modules/roster'

function load (answers, href = EDITOR_HREF) {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined })
    const next = answers.shift()
    if (next instanceof Error) throw next
    return { ok: next.status < 400, status: next.status, json: async () => next.body }
  }
  const window = { location: { href } }
  // eslint-disable-next-line no-new-func
  const api = new Function('fetch', 'window', 'groupIdFromUrl',
    `${source}\nreturn { postStudents, postClasses, postTeachers, currentGroupId, waitForAccessUpdate }`)(fetch, window, groupIdFromUrl)
  return { api, calls }
}

// The screen prints this value, so "no group" must stay '' rather than the helper's undefined.
describe('currentGroupId', () => {
  it.each([
    [EDITOR_HREF, 'group-abc'],
    ['https://x.test/editor-modules/group-abc/roster/index.html', 'group-abc'],
    ['https://x.test/app/#/groups', '']
  ])('%s -> %p', (href, expected) => {
    expect(load([], href).api.currentGroupId()).toBe(expected)
  })
})

describe('imports run in the background and are polled until done', () => {
  it('sends background:true, polls the job, and returns the import body', async () => {
    const { api, calls } = load([
      { status: 202, body: { ok: true, jobId: 'j1', status: 'running' } },
      { status: 200, body: { ok: true, status: 'running' } },
      { status: 200, body: { ok: true, status: 'done', httpStatus: 200, result: { applied: true, written: 3 } } }
    ])

    const result = await api.postStudents([{ sourcedId: '1' }], { dryRun: false })

    expect(result).toEqual({ applied: true, written: 3 })
    expect(calls[0]).toMatchObject({ url: '/api/v1/group-abc/roster/students', method: 'POST' })
    expect(calls[0].body.background).toBe(true)
    expect(calls.slice(1).map(call => call.url)).toEqual(['/api/v1/group-abc/roster/jobs/j1', '/api/v1/group-abc/roster/jobs/j1'])
  })

  it('returns a refusal body as it came, like a direct call does', async () => {
    const { api } = load([
      { status: 202, body: { ok: true, jobId: 'j2', status: 'running' } },
      { status: 200, body: { ok: true, status: 'done', httpStatus: 400, result: { ok: false, code: 'LOCATION_LIST_MISSING' } } }
    ])
    expect(await api.postClasses([], { year: '2026' })).toEqual({ ok: false, code: 'LOCATION_LIST_MISSING' })
  })

  it('takes a direct answer from an older server that ignores background', async () => {
    const { api, calls } = load([{ status: 200, body: { ok: true, applied: true } }])
    expect(await api.postTeachers([], {})).toEqual({ ok: true, applied: true })
    expect(calls).toHaveLength(1)
  })

  it('rides out a dropped poll and keeps checking', async () => {
    const { api } = load([
      { status: 202, body: { ok: true, jobId: 'j3', status: 'running' } },
      new Error('network down'),
      { status: 200, body: { ok: true, status: 'done', httpStatus: 200, result: { applied: true } } }
    ])
    expect(await api.postStudents([], {})).toEqual({ applied: true })
  })

  it('says so when the server has lost the job, rather than reporting success', async () => {
    const { api } = load([
      { status: 202, body: { ok: true, jobId: 'j4', status: 'running' } },
      { status: 404, body: { ok: false, code: 'JOB_NOT_FOUND', message: 'No such import is running for you.' } }
    ])
    await expect(api.postStudents([], {})).rejects.toThrow('No such import is running for you.')
  })
})

describe('waitForAccessUpdate', () => {
  it('polls the group\'s access update until it is no longer running, and returns it', async () => {
    const { api, calls } = load([
      { status: 200, body: { ok: true, status: 'running', startedAt: 1 } },
      { status: 200, body: { ok: true, status: 'done', result: { accessReconcile: { written: 2 } } } }
    ])
    const update = await api.waitForAccessUpdate()
    expect(update).toMatchObject({ status: 'done' })
    expect(calls.map(call => call.url)).toEqual(['/api/v1/group-abc/roster/access-update', '/api/v1/group-abc/roster/access-update'])
  })

  it('rides out a dropped poll', async () => {
    const { api } = load([new Error('network'), { status: 200, body: { ok: true, status: 'failed', message: 'boom' } }])
    expect(await api.waitForAccessUpdate()).toMatchObject({ status: 'failed', message: 'boom' })
  })
})
