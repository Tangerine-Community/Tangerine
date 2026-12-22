/**
 * The /csv download gate (audit run-1 #18) requires can_access_download_csv, which used to be
 * needed only to GENERATE an export. The owner's ruling: every group's Admin and Member roles hold it.
 */
const { grantCsvDownload } = require('./v3.50.3.js')

describe('grantCsvDownload', () => {
  it('adds can_access_download_csv to the Admin and Member roles that lack it', () => {
    const group = { _id: 'group-sunrise', label: 'Sunrise', roles: [
      { role: 'Admin', permissions: ['can_access_data'] },
      { role: 'member', permissions: [] },
      { role: 'Enumerator', permissions: ['can_access_forms'] }
    ] }
    expect(grantCsvDownload(group).roles).toEqual([
      { role: 'Admin', permissions: ['can_access_data', 'can_access_download_csv'] },
      { role: 'member', permissions: ['can_access_download_csv'] },
      { role: 'Enumerator', permissions: ['can_access_forms'] }
    ])
  })
  it('returns null when nothing changes, so the doc is not rewritten', () => {
    expect(grantCsvDownload({ _id: 'g', roles: [{ role: 'Admin', permissions: ['can_access_download_csv'] }] })).toBeNull()
    expect(grantCsvDownload({ _id: 'g' })).toBeNull()
  })
  it('does not change the doc it was given', () => {
    const group = { _id: 'g', roles: [{ role: 'Member', permissions: [] }] }
    grantCsvDownload(group)
    expect(group.roles[0].permissions).toEqual([])
  })
})

describe('grantCsvDownloadOnGroups', () => {
  const { grantCsvDownloadOnGroups } = require('./v3.50.3.js')
  const groups = [
    { _id: 'group-ok', roles: [{ role: 'Admin', permissions: [] }] },
    { _id: 'group-conflict', roles: [{ role: 'Admin', permissions: [] }] },
    { _id: 'group-done', roles: [{ role: 'Admin', permissions: ['can_access_download_csv'] }] }
  ]
  const groupsDb = (putFails) => ({
    allDocs: async () => ({ rows: groups.map(doc => ({ doc })) }),
    put: jest.fn(async (doc) => { if (putFails(doc)) { const e = new Error('conflict'); e.status = 409; throw e } return { ok: true } })
  })

  it('counts a failed write, so the upgrade exits non-zero and runs again', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    const result = await grantCsvDownloadOnGroups(groupsDb(doc => doc._id === 'group-conflict'))
    log.mockRestore()
    expect(result).toEqual({ granted: 1, failed: 1 })
  })

  it('ADMIT: grants every group that lacks the permission and writes none that has it', async () => {
    const db = groupsDb(() => false)
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    const result = await grantCsvDownloadOnGroups(db)
    log.mockRestore()
    expect(result).toEqual({ granted: 2, failed: 0 })
    expect(db.put.mock.calls.map(c => c[0]._id)).toEqual(['group-ok', 'group-conflict'])
  })

  it('go() fails the upgrade when the grant or the CSV backfill failed', () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, 'v3.50.3.js'), 'utf8')
    const body = source.slice(source.indexOf('async function go ()'))
    expect(body).toMatch(/if \(grant\.failed\) \{ process\.exitCode = 1 \}/)
    expect(body).toMatch(/if \(csv\.failed\) \{ process\.exitCode = 1 \}/)
  })
})
