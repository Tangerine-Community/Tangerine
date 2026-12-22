/**
 * The sync screen's "Downloaded" number: every pulled record still on the device (roster and own records for an upload-only user).
 * Read from the database, not the last sync's `pulled`, so a scope narrow lowers it and a re-download cannot double it.
 */
const os = require('os')
const path = require('path')
const fs = require('fs')
const PouchDB = require('pouchdb')
const { recordDownloadedIds, countDownloaded } = require('../../../client/src/app/sync/downloaded-records')

describe('downloaded records count', () => {
  let dir, db
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-count-'))
    db = new PouchDB(path.join(dir, 'user'))
  })
  afterEach(async () => {
    await db.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('counts pulled records that are on the device', async () => {
    await db.bulkDocs([{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }])
    await recordDownloadedIds(db, ['a', 'b', 'c'])
    expect(await countDownloaded(db)).toBe(3)
  })

  it('is 0 before anything was pulled', async () => {
    expect(await countDownloaded(db)).toBe(0)
  })

  it('does not count a record created on this device', async () => {
    await db.bulkDocs([{ _id: 'pulled' }, { _id: 'mine' }])
    await recordDownloadedIds(db, ['pulled'])
    expect(await countDownloaded(db)).toBe(1)
  })

  it('counts a record pulled twice once (re-download)', async () => {
    await db.bulkDocs([{ _id: 'a' }, { _id: 'b' }])
    await recordDownloadedIds(db, ['a', 'b'])
    await recordDownloadedIds(db, ['b', 'a'])
    expect(await countDownloaded(db)).toBe(2)
  })

  it('drops a record that is no longer on the device (scope narrow)', async () => {
    await db.bulkDocs([{ _id: 'a' }, { _id: 'b' }])
    await recordDownloadedIds(db, ['a', 'b'])
    await db.remove(await db.get('b'))
    expect(await countDownloaded(db)).toBe(1)
  })

  it('keeps every id when two pulls record at the same time', async () => {
    await db.bulkDocs([{ _id: 'a' }, { _id: 'b' }])
    await Promise.all([recordDownloadedIds(db, ['a']), recordDownloadedIds(db, ['b'])])
    expect(await countDownloaded(db)).toBe(2)
  })
})
