// Pins that `uploadDatetime` is written BEFORE the upload by `uploadWithStamp` (client/src/app/sync/upload-stamp.ts)
// and never after (a post-push stamp on a pulled shared document made conflicting stamp-only revisions).
// Karma tests the helper; this spec reads `syncing.service.ts` source for the wiring (importing it is circular).
const fs = require('fs')
const path = require('path')

const CLIENT = path.join(__dirname, '..', '..', '..', 'client', 'src', 'app')
const SERVICE = path.join(CLIENT, 'core', 'sync-records', '_services', 'syncing.service.ts')
const HELPER = path.join(CLIENT, 'sync', 'upload-stamp.ts')

// The body of the helper's `stamp` function, from its signature to the next top-level function.
function stampBody (source) {
  const start = source.indexOf('function stamp (')
  if (start === -1) { return null }
  const end = source.indexOf('\nfunction ', start + 1)
  return source.slice(start, end === -1 ? undefined : end)
}

describe('pin: the uploadDatetime stamp is written before the upload, never after', () => {
  let service
  let helper

  beforeAll(() => {
    service = fs.readFileSync(SERVICE, 'utf8')
    helper = fs.readFileSync(HELPER, 'utf8')
  })

  it('finds both upload paths going through uploadWithStamp', () => {
    // The admit half: if this fails the spec is reading the wrong file and every other
    // assertion below would pass vacuously.
    expect(service).toContain("import { uploadWithStamp } from '../../../sync/upload-stamp'")
    // Two-way (wraps the whole replication) and legacy (wraps each POST).
    expect(service.match(/await uploadWithStamp\(/g) || []).toHaveLength(2)
  })

  it('two-way sync stamps the upload queue around syncImproved and rolls back all on a push error, else only the refused records', () => {
    expect(service).toMatch(/uploadWithStamp\(\s*DB,\s*pendingDocIds,\s*\(\) => this\.syncService\.syncImproved\(/)
    expect(service).toMatch(/async status => \(status && status\.pushError\) \? true : this\.setAsideAmong\(username, pendingDocIds\)/)
  })

  it('the sync service writes no stamp of its own -- none after a pull, none after a push', () => {
    expect(service).not.toContain('markDocsAsUploaded')
    expect(service).not.toContain('postPullDocIds')
    expect(service).not.toMatch(/uploadDatetime\s*(=[^=]|:)/)
  })

  it('the helper stamps before the upload and rolls back on a throw and on a reported failure', () => {
    const stampAt = helper.indexOf('db.upsert(id, doc => stamp(doc, now))')
    const uploadAt = helper.indexOf('result = await upload()')
    expect(stampAt).toBeGreaterThan(-1)
    expect(uploadAt).toBeGreaterThan(stampAt)
    expect(helper).toMatch(/catch \(error\) \{\s*await rollback\(db, docIds, now\)\s*throw error/)
    expect(helper).toMatch(/const verdict = await failed\(result\)/)
    expect(helper).toMatch(/Array\.isArray\(verdict\) \? docIds\.filter\(id => verdict\.includes\(id\)\) : verdict \? docIds : \[\]/)
    expect(helper).toMatch(/if \(back\.length\) \{ await rollback\(db, back, now\) \}/)
  })

  it('PINS: rosterOwned is the ONLY document class exempted from the stamp', () => {
    // A roster-owned document is read-only on the device; a local revision would be refused by the
    // roster guard and fail the whole push. The other `return false` is a missing document (no `_rev`),
    // which the stamp must not create. Widen this and the assertion goes red on purpose.
    const body = stampBody(helper)
    expect(body).not.toBeNull()
    expect(body).toMatch(/if \(doc\.rosterOwned === true\) \{ return false \}/)
    expect(body).toMatch(/if \(!doc \|\| !doc\._rev\) \{ return false \}/)
    expect(body.match(/return false/g) || []).toHaveLength(2)
    expect(body).not.toContain('student-log')
    expect(body).not.toContain('accessUserIds')
  })
})
