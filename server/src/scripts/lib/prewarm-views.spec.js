/**
 * index-all-groups-views warms every view, one at a time, and must not pile a build onto a CouchDB
 * that is already indexing or compacting. A failed request (CouchDB restarting, a proxy timeout)
 * is retried until the service is back, and the run carries on from that step: views already
 * warmed are not queried again. The endpoint carries the admin password, so no log line may.
 */
const prewarmViews = require('./prewarm-views.js')

const TARGET = 'http://admin:s3cret@couchdb:5984/'
const ddocs = {
  'group-a': [{ id: '_design/one', doc: { views: { v1: {}, v2: {} } } }, { id: '_design/plain', doc: { language: 'javascript' } }],
  'group-b': [{ id: '_design/two', doc: { views: { v3: {} } } }]
}

function couch ({ tasks = [], fail = {}, missing = [] } = {}) {
  const calls = []
  const get = async (url) => {
    const path = url.replace('http://admin:s3cret@couchdb:5984', '')
    calls.push(path)
    if (fail[path] > 0) { fail[path]--; const e = new Error('socket hang up'); throw e }
    if (missing.some(m => path.startsWith(m))) { const e = new Error('not found'); e.response = { status: 404 }; throw e }
    if (path === '/_active_tasks') { return { data: tasks.length ? tasks.shift() : [] } }
    if (path === '/_all_dbs') { return { data: Object.keys(ddocs) } }
    const db = path.split('/')[1]
    if (path.includes('/_all_docs')) { return { data: { rows: ddocs[db] } } }
    return { data: { rows: [] } }
  }
  return { calls, get }
}
const run = (c, extra = {}) => {
  const lines = []
  return prewarmViews({ target: TARGET, get: c.get, sleep: async () => {}, log: l => lines.push(l), ...extra }).then(() => lines)
}
const viewCalls = (calls) => calls.filter(p => p.includes('/_view/'))

describe('prewarm-views', () => {
  it('queries every view of every database once, in order', async () => {
    const c = couch()
    await run(c)
    expect(viewCalls(c.calls)).toEqual([
      '/group-a/_design/one/_view/v1?limit=0',
      '/group-a/_design/one/_view/v2?limit=0',
      '/group-b/_design/two/_view/v3?limit=0'
    ])
  })

  it('warms only the databases the filter accepts', async () => {
    const c = couch()
    await run(c, { onlyDatabase: db => db === 'group-b' })
    expect(viewCalls(c.calls)).toEqual(['/group-b/_design/two/_view/v3?limit=0'])
    expect(c.calls.some(p => p.startsWith('/group-a/'))).toBe(false)
  })

  it('waits while CouchDB is indexing or compacting before it warms the next view', async () => {
    const c = couch({ tasks: [[{ type: 'indexer' }], [{ type: 'database_compaction' }], []] })
    await run(c)
    const first = c.calls.indexOf('/group-a/_design/one/_view/v1?limit=0')
    expect(c.calls.slice(0, first).filter(p => p === '/_active_tasks')).toHaveLength(3)
  })

  it('does not wait on replication, which never ends while it is continuous', async () => {
    const c = couch({ tasks: [[{ type: 'replication' }]] })
    await run(c)
    expect(c.calls.filter(p => p === '/_active_tasks').length).toBe(3)
  })

  it('retries a failed step until CouchDB answers, then carries on without re-querying warmed views', async () => {
    const c = couch({ fail: { '/group-a/_design/one/_view/v2?limit=0': 2, '/_all_dbs': 1 } })
    const lines = await run(c)
    const views = viewCalls(c.calls)
    expect(views.filter(p => p.endsWith('/v1?limit=0'))).toHaveLength(1)
    expect(views.filter(p => p.endsWith('/v2?limit=0'))).toHaveLength(3)
    expect(views[views.length - 1]).toBe('/group-b/_design/two/_view/v3?limit=0')
    expect(lines.join('\n')).toMatch(/retrying/)
  })

  it('skips a database that is gone instead of retrying it forever', async () => {
    const c = couch({ missing: ['/group-a/'] })
    await run(c)
    expect(viewCalls(c.calls)).toEqual(['/group-b/_design/two/_view/v3?limit=0'])
  })

  it('asks a view CouchDB refuses with 500 three times, then skips it and warms the rest', async () => {
    const c = couch()
    const get = c.get
    c.get = async (url) => {
      if (url.endsWith('/v1?limit=0')) { c.calls.push('v1-500'); const e = new Error('os_process_error'); e.response = { status: 500 }; throw e }
      return get(url)
    }
    await run(c)
    expect(c.calls.filter(p => p === 'v1-500')).toHaveLength(3)
    expect(viewCalls(c.calls)).toEqual(['/group-a/_design/one/_view/v2?limit=0', '/group-b/_design/two/_view/v3?limit=0'])
  })

  it('returns what it skipped, but not a view or database that is gone', async () => {
    const c = couch({ missing: ['/group-b/'] })
    const get = c.get
    c.get = async (url) => {
      if (url.endsWith('/v1?limit=0')) { const e = new Error('emfile'); e.response = { status: 500, data: { error: 'emfile' } }; throw e }
      return get(url)
    }
    const options = { target: TARGET, get: c.get, sleep: async () => {}, log: () => {} }
    expect(await prewarmViews(options)).toEqual(['/group-a/_design/one/_view/v1?limit=0'])
    expect(await prewarmViews({ ...options, get: couch().get })).toEqual([])
  })

  it('builds a view that answers 500 once, and does not count it as skipped', async () => {
    const c = couch()
    const get = c.get
    let n = 0
    c.get = async (url) => {
      if (url.endsWith('/v3?limit=0') && n++ < 1) { const e = new Error('emfile'); e.response = { status: 500, data: { error: 'emfile' } }; throw e }
      return get(url)
    }
    expect(await prewarmViews({ target: TARGET, get: c.get, sleep: async () => {}, log: () => {} })).toEqual([])
    expect(n).toBe(2)
  })

  it('retries a proxy 503 while CouchDB restarts', async () => {
    const c = couch()
    const get = c.get
    let n = 0
    c.get = async (url) => {
      if (url.endsWith('/v3?limit=0') && n++ < 2) { const e = new Error('unavailable'); e.response = { status: 503 }; throw e }
      return get(url)
    }
    await run(c)
    expect(viewCalls(c.calls)).toContain('/group-b/_design/two/_view/v3?limit=0')
    expect(n).toBe(3)
  })

  it('asks again after a 500 timeout, because CouchDB goes on building that index', async () => {
    const c = couch()
    const get = c.get
    let n = 0
    c.get = async (url) => {
      if (url.endsWith('/v3?limit=0') && n++ < 2) { const e = new Error('timeout'); e.response = { status: 500, data: { error: 'timeout' } }; throw e }
      return get(url)
    }
    await run(c)
    expect(n).toBe(3)
  })

  it('buildView builds one view, asks again after a timeout, and never checks for other work', async () => {
    const c = couch({ fail: { '/group-a/_design/one/_view/one?limit=0': 1 } })
    await prewarmViews.buildView({ target: TARGET, get: c.get, sleep: async () => {}, log: () => {} }, 'group-a', 'one')
    expect(c.calls).toEqual(['/group-a/_design/one/_view/one?limit=0', '/group-a/_design/one/_view/one?limit=0'])
  })

  it('never logs the admin credentials in the endpoint', async () => {
    const c = couch({ fail: { '/_all_dbs': 1 }, tasks: [[{ type: 'indexer' }]] })
    const lines = await run(c)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join('\n')).not.toMatch(/s3cret|admin:/)
  })
})
