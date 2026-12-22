import { shouldUseSyncProxy, syncProxyUrl, bearerFetch, syncProxyPouchOptions } from './sync-transport'

const IMPROVED = { improvedAccessToken: 'tok-abc', groupId: 'group-1', serverUrl: 'https://server/' }

describe('shouldUseSyncProxy', () => {
  it('uses the proxy for an improved group holding an access token', () => {
    expect(shouldUseSyncProxy('improved', IMPROVED)).toBe(true)
  })

  it('leaves a legacy group on the credentialed sync-session URL', () => {
    // A legacy group's server may predate the route entirely; nothing about `/db` changes for it.
    expect(shouldUseSyncProxy('legacy', IMPROVED)).toBe(false)
    expect(shouldUseSyncProxy(undefined, IMPROVED)).toBe(false)
  })

  it('falls back when there is no access token to authenticate with', () => {
    // The proxy accepts ONLY the per-user Bearer credential. Without one there is nothing to send,
    // so falling back is required — pointing at the proxy would 401 every sync.
    expect(shouldUseSyncProxy('improved', { ...IMPROVED, improvedAccessToken: undefined })).toBe(false)
    expect(shouldUseSyncProxy('improved', { ...IMPROVED, improvedAccessToken: '' })).toBe(false)
  })

  it('falls back when the group or server is not known', () => {
    expect(shouldUseSyncProxy('improved', { ...IMPROVED, groupId: undefined })).toBe(false)
    expect(shouldUseSyncProxy('improved', { ...IMPROVED, serverUrl: undefined })).toBe(false)
  })

  it('does not throw on absent syncDetails', () => {
    expect(shouldUseSyncProxy('improved', null)).toBe(false)
  })
})

describe('syncProxyUrl', () => {
  it('builds the route the server registered', () => {
    expect(syncProxyUrl('https://server/', 'group-1')).toBe('https://server/api/group-1/sync/db')
  })

  it('tolerates a serverUrl with or without a trailing slash', () => {
    // appConfig.serverUrl carries one by convention, but a hand-edited config may not.
    expect(syncProxyUrl('https://server', 'group-1')).toBe('https://server/api/group-1/sync/db')
    expect(syncProxyUrl('https://server///', 'group-1')).toBe('https://server/api/group-1/sync/db')
  })

  it('never produces a URL carrying credentials', () => {
    // The whole point: no userinfo in the URL, so nothing to leak into a log or a network panel.
    expect(syncProxyUrl('https://server/', 'group-1')).not.toContain('@')
  })
})

describe('bearerFetch', () => {
  it('sends the Bearer credential on every request', async () => {
    let seen
    const wrapped = bearerFetch('tok-abc', (url, opts) => { seen = { url, opts }; return Promise.resolve('ok') })
    await wrapped('https://server/api/group-1/sync/db/_changes', { method: 'GET', headers: new Headers() })
    expect(seen.opts.headers.get('Authorization')).toBe('Bearer tok-abc')
  })

  it('accepts a plain-object headers bag', async () => {
    let seen
    const wrapped = bearerFetch('tok-abc', (url, opts) => { seen = opts; return Promise.resolve('ok') })
    await wrapped('https://server/x', { headers: { 'Content-Type': 'application/json' } })
    expect(seen.headers.get('Authorization')).toBe('Bearer tok-abc')
    expect(seen.headers.get('Content-Type')).toBe('application/json')
  })

  it('works when PouchDB passes no options at all', async () => {
    let seen
    const wrapped = bearerFetch('tok-abc', (url, opts) => { seen = opts; return Promise.resolve('ok') })
    await wrapped('https://server/x')
    expect(seen.headers.get('Authorization')).toBe('Bearer tok-abc')
  })

  it('replaces rather than stacks the credential on a retried request', async () => {
    // A replication retry can hand back the same options object. Two Authorization values would be
    // sent as one comma-joined header and rejected.
    let seen
    const wrapped = bearerFetch('tok-new', (url, opts) => { seen = opts; return Promise.resolve('ok') })
    const headers = new Headers({ 'Authorization': 'Bearer tok-old' })
    await wrapped('https://server/x', { headers })
    expect(seen.headers.get('Authorization')).toBe('Bearer tok-new')
  })

  it('preserves the method and body the replicator set', async () => {
    let seen
    const wrapped = bearerFetch('tok-abc', (url, opts) => { seen = opts; return Promise.resolve('ok') })
    await wrapped('https://server/x', { method: 'POST', body: '{"docs":[]}', headers: new Headers() })
    expect(seen.method).toBe('POST')
    expect(seen.body).toBe('{"docs":[]}')
  })
})

describe('syncProxyPouchOptions', () => {
  it('skips setup so PouchDB never tries to create the remote database', () => {
    // The proxy allow-lists `GET /` and refuses `PUT /`; a setup probe would read as a sync error.
    expect(syncProxyPouchOptions('tok-abc', () => Promise.resolve('ok')).skip_setup).toBe(true)
  })

  it('carries the fetch override', () => {
    expect(typeof syncProxyPouchOptions('tok-abc', () => Promise.resolve('ok')).fetch).toBe('function')
  })
})
