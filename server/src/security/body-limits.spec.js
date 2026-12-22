/**
 * An unauthenticated caller must not make the server buffer a gigabyte: every route gets a small global body limit,
 * and the few large-body routes (`_bulk_docs`, device upload) opt in to a large parser mounted after their own auth.
 */
const { SMALL_LIMIT, LARGE_LIMIT, isLargeBodyPath } = require('./body-limits.js')

describe('the large-body allow-list', () => {
  it('admits the device replication proxy, which pushes _bulk_docs', () => {
    expect(isLargeBodyPath('/api/group-abc/sync/db/_bulk_docs')).toBe(true)
  })

  it('admits the editor couch proxy, which writes whole documents', () => {
    expect(isLargeBodyPath('/api/group-abc/couch/group-abc/_bulk_docs')).toBe(true)
  })

  it('admits both device upload routes', () => {
    expect(isLargeBodyPath('/api/group-abc/upload')).toBe(true)
    expect(isLargeBodyPath('/upload/group-abc')).toBe(true)
  })

  it('admits the legacy /db proxy, which is still the unmigrated push path', () => {
    expect(isLargeBodyPath('/db/group-abc/_bulk_docs')).toBe(true)
  })

  it('refuses everything else — /login above all', () => {
    expect(isLargeBodyPath('/login')).toBe(false)
    expect(isLargeBodyPath('/api/group-abc/some-doc-id')).toBe(false)
    expect(isLargeBodyPath('/app/group-abc/registration/claim')).toBe(false)
  })

  it('is not fooled by a prefix that merely starts the same way', () => {
    // A substring match here would hand the large ceiling to a route nobody reviewed.
    expect(isLargeBodyPath('/api/group-abc/uploaded')).toBe(false)
    expect(isLargeBodyPath('/api/group-abc/upload-check')).toBe(false)
    expect(isLargeBodyPath('/uploader/group-abc')).toBe(false)
    expect(isLargeBodyPath('/api/group-abc/couch')).toBe(false)
    expect(isLargeBodyPath('/dbx/group-abc')).toBe(false)
  })

  it('is not fooled by a traversal segment climbing out of an allowed prefix', () => {
    expect(isLargeBodyPath('/api/group-abc/sync/db/../../../login')).toBe(false)
  })

  it('keeps the small ceiling genuinely small and the large one larger', () => {
    expect(SMALL_LIMIT).toBe('1mb')
    expect(LARGE_LIMIT).toBe('1gb')
  })
})

describe('express-app wiring', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
  // Strip line comments only: a /* */ sweep swallows the file on one unbalanced JSDoc, and this
  // file's own documentation would otherwise satisfy the assertions below.
  const lines = source.split(/\r?\n/).map(l => l.replace(/\/\/.*$/, ''))
  const code = lines.join('\n')

  it('mounts no global body parser at the large limit', () => {
    const globals = lines.filter(l => /^\s*app\.use\((exceptLargeBodyPaths\()?\s*bodyParser/.test(l))
    expect(globals.length).toBeGreaterThan(0)
    for (const line of globals) {
      expect(line).not.toContain('gb')
      expect(line).not.toMatch(/LARGE_LIMIT|largeJson|largeText/)
    }
  })

  it('gives the /db proxy a bounded limit rather than a gigabyte', () => {
    // The proxy buffers before CouchDB ever answers, so its limit is ours to set. It stays on the
    // large allow-list because unmigrated devices push _bulk_docs through it — which is one more
    // reason /db has to close.
    const proxyBlock = code.slice(code.indexOf('var couchProxy'), code.indexOf("var mountpoint"))
    expect(proxyBlock).toContain('LARGE_LIMIT')
    expect(proxyBlock).not.toContain("'1gb'")
  })

  it('puts an auth middleware before every large parser on a route', () => {
    const AUTH = /isAuthenticated|hasUploadToken|hasDeviceOrUploadToken|requireDeviceCredential|permitOnGroupIf|hasSurveyUploadKey/
    const routes = lines.filter(l => /app\.(get|post|put|all|delete)\(/.test(l) && /largeJson|largeText/.test(l))
    expect(routes.length).toBeGreaterThan(0)
    for (const line of routes) {
      const parserAt = line.search(/largeJson|largeText/)
      const before = line.slice(0, parserAt)
      expect(before).toMatch(AUTH)
    }
  })

  it('leaves no route on the large allow-list without a large parser', () => {
    // Otherwise the small global limit silently 413s a legitimate replication push.
    for (const marker of ["'/api/:groupId/upload'", "'/upload/:groupId'", '/api/:groupId/sync/db', '/api/:groupId/couch/:db']) {
      const line = lines.find(l => l.includes(marker) && /app\.(post|all)\(/.test(l))
      expect(line).toBeTruthy()
      expect(line).toMatch(/largeJson|largeText/)
    }
  })
})

describe('upload file-size ceiling (T_UPLOAD_MAX_BYTES)', () => {
  const express = require('express')
  const request = require('supertest')
  const fs = require('fs')
  const os = require('os')
  const path = require('path')

  const withEnv = (value, fn) => {
    const saved = process.env.T_UPLOAD_MAX_BYTES
    if (value === undefined) delete process.env.T_UPLOAD_MAX_BYTES
    else process.env.T_UPLOAD_MAX_BYTES = value
    try {
      let mod
      jest.isolateModules(() => { mod = require('./body-limits.js') })
      return fn(mod)
    } finally {
      if (saved === undefined) delete process.env.T_UPLOAD_MAX_BYTES
      else process.env.T_UPLOAD_MAX_BYTES = saved
    }
  }

  const post = async (mod, bytes) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-max-'))
    const app = express()
    app.post('/up', mod.limitedUpload(dir).any(), (req, res) => res.sendStatus(200))
    try {
      return (await request(app).post('/up').attach('media', Buffer.alloc(bytes), 'a.bin')).status
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }

  it('defaults to 1 GiB when unset', () => {
    withEnv(undefined, mod => expect(mod.UPLOAD_MAX_BYTES).toBe(1024 * 1024 * 1024))
  })

  // multer 2.2.0 refused a file of exactly the limit; from 2.5 the limit is the largest size admitted.
  it('an env value sets the per-file ceiling: over it answers 413, at or under it is admitted', async () => {
    const mod = withEnv('100', m => m)
    expect(await post(mod, 101)).toBe(413)
    expect(await post(mod, 100)).toBe(200)
  })

  it('a value that is not a positive whole number falls back to the default', () => {
    for (const bad of ['abc', '0', '-5', '1.5', '10mb', '']) {
      withEnv(bad, mod => expect(mod.UPLOAD_MAX_BYTES).toBe(1024 * 1024 * 1024))
    }
  })
})
