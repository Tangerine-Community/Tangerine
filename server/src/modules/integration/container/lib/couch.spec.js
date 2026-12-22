/**
 * The worker's CouchDB client.
 *
 * ⛔ THE BUG THIS PINS, measured on the rig 2026-09-16: Node 20's global `fetch` (undici) REFUSES a
 * URL that carries userinfo -- "Request cannot be constructed from a URL that includes credentials".
 * Every credentialed endpoint in this deployment looks exactly like that (`T_COUCHDB_ENDPOINT` and
 * wedge's `--url` both carry `user:pass@`), so every single request threw, wedge advanced its
 * sequence past each change, and its own error handler wrote an Error object to a stream -- which
 * turned the whole thing into an `ERR_INVALID_ARG_TYPE` crash loop that named nothing.
 *
 * So the credential moves to an `Authorization` header, in the ONE function that builds every
 * request. It must also never appear in a URL again: a credentialed URL ends up in logs, in error
 * messages and in `state.json`.
 */

const { createCouchClient } = require('./couch.js')

const capture = () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify({ ok: true }) }
  }
  return { calls, fetchImpl }
}

describe('createCouchClient', () => {

  it('moves credentials out of the URL and into an Authorization header', async () => {
    const { calls, fetchImpl } = capture()
    const db = createCouchClient('http://admin:password@couchdb:5984/', 'group-a', { fetchImpl })
    await db.get('digest:School:S1')
    expect(calls[0].url).toBe('http://couchdb:5984/group-a/digest%3ASchool%3AS1')
    expect(calls[0].url).not.toContain('password')
    expect(calls[0].options.headers.authorization)
      .toBe(`Basic ${Buffer.from('admin:password').toString('base64')}`)
  })

  it('keeps a password containing URL-escaped characters intact', async () => {
    const { calls, fetchImpl } = capture()
    const db = createCouchClient('http://admin:p%40ss%3Aword@couchdb:5984', 'group-a', { fetchImpl })
    await db.info()
    expect(calls[0].options.headers.authorization)
      .toBe(`Basic ${Buffer.from('admin:p@ss:word').toString('base64')}`)
  })

  it('sends NO Authorization header when the endpoint carries no credentials', async () => {
    // The admit case for the other direction: an uncredentialed endpoint must not grow an empty
    // `Basic Og==` header, which CouchDB reads as a failed login rather than as an anonymous request.
    const { calls, fetchImpl } = capture()
    const db = createCouchClient('http://couchdb:5984', 'group-a', { fetchImpl })
    await db.info()
    expect(calls[0].options.headers && calls[0].options.headers.authorization).toBeUndefined()
  })

  it('still sends the content type on a body, and still encodes the document id', async () => {
    const { calls, fetchImpl } = capture()
    const db = createCouchClient('http://admin:password@couchdb:5984', 'group-a', { fetchImpl })
    await db.put({ _id: 'digest:District:D 1', x: 1 })
    expect(calls[0].url).toBe('http://couchdb:5984/group-a/digest%3ADistrict%3AD%201')
    expect(calls[0].options.method).toBe('PUT')
    expect(calls[0].options.headers['content-type']).toBe('application/json')
    expect(calls[0].options.headers.authorization).toBeDefined()
  })
})

describe('allDigests -- the ranged read the batch manifest is built from', () => {

  // ⛔ A RANGE, never the whole database. `startkey`/`endkey` keep this on the `digest:` span of the
  // primary index; the digests on the rig total 213 KB, so one request replaces up to 150 opens per
  // deletion. `include_docs` is the whole point -- the ids alone cannot say which rows a digest
  // holds, which is what `allDigestIds` is for and why both exist.
  it('reads only the digest span, with the documents', async () => {
    const { calls, fetchImpl } = capture()
    const db = createCouchClient('http://admin:secret@couchdb:5984/', 'group-a', { fetchImpl })
    await db.allDigests('digest:')
    expect(calls[0].url).toContain('/group-a/_all_docs?')
    expect(decodeURIComponent(calls[0].url)).toContain('startkey="digest:"')
    expect(decodeURIComponent(calls[0].url)).toContain('include_docs=true')
    expect(decodeURIComponent(calls[0].url)).toContain('endkey="digest:￰"')
  })

  it('hands back the documents, skipping a row CouchDB could not return', async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      async text () {
        return JSON.stringify({ rows: [
          { id: 'digest:School:S1', doc: { _id: 'digest:School:S1', contributions: {} } },
          { id: 'digest:School:S2', value: { deleted: true } }
        ] })
      }
    })
    const db = createCouchClient('http://admin:secret@couchdb:5984/', 'group-a', { fetchImpl })
    expect(await db.allDigests('digest:')).toEqual([{ _id: 'digest:School:S1', contributions: {} }])
  })
})

describe('compact -- the one housekeeping verb', () => {

  it('POSTs to _compact on the database it was built for', async () => {
    const seen = []
    const fetchImpl = async (url, options) => {
      seen.push({ url, method: options.method, type: (options.headers || {})['content-type'] })
      return { ok: true, status: 202, statusText: 'Accepted', async text () { return '{"ok":true}' } }
    }
    const client = createCouchClient('http://admin:secret@couchdb:5984/', 'group-a', { fetchImpl })
    expect(await client.compact()).toEqual({ ok: true })
    expect(seen[0].url).toBe('http://couchdb:5984/group-a/_compact')
    expect(seen[0].method).toBe('POST')
    // CouchDB refuses _compact without a JSON content type, and an empty body would not set one.
    expect(seen[0].type).toBe('application/json')
  })
})
