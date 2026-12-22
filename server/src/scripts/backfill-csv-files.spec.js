/**
 * Audit run-1 #18 migration. The /csv download gate admits only files a csv_datasets doc lists, so
 * exports made before it need their files recorded once. The plan is computed from the /csv state
 * files and the existing docs; a file with no state file cannot be mapped to a group and stays 404.
 */
const { planBackfill } = require('./backfill-csv-files.js')

const datasetDoc = { _id: 'd1', groupId: 'group-sunrise', fileName: 'Sunrise-1.zip', stateUrl: '/csv/Sunrise-1.state.json' }
const stateFiles = {
  'Sunrise-1.state.json': { dbName: 'group-sunrise-reporting', csvs: [{ formId: 'reading', outputPath: '/csv/Sunrise-Reading-2.csv', complete: true }] },
  'Sunrise-Reading-2.state.json': { dbName: 'group-sunrise-reporting', formId: 'reading', outputPath: '/csv/Sunrise-Reading-2.csv' },
  'Harbour-Maths-3.state.json': { dbName: 'group-harbour-reporting-sanitized', formId: 'maths', outputPath: '/csv/Harbour-Maths-3.csv', startTime: '2026-10-01T00:00:00.000Z' },
  'Orphan-4.state.json': { dbName: 'group-harbour-reporting', csvs: [{ outputPath: '/csv/Orphan-Form-5.csv' }] },
  'monthly.json': { groups: [{ id: 'group-sunrise', outputPath: '/csv/csv-data-sets-monthly-group-sunrise.zip' }] },
  'csv-data-sets-monthly-group-sunrise.state.json': { dbName: 'group-sunrise-reporting', csvs: [{ outputPath: '/csv/Sunrise-Writing-6.csv' }] },
  'Sunrise-Writing-6.state.json': { dbName: 'group-sunrise-reporting', formId: 'writing', outputPath: '/csv/Sunrise-Writing-6.csv' },
  'NoGroup-7.state.json': { formId: 'x', outputPath: '/csv/NoGroup-7.csv' }
}

describe('planBackfill', () => {
  const plan = planBackfill({ stateFiles, docs: [datasetDoc] })

  it('adds the zip, its state file and each per-form CSV with its state to an existing dataset doc', () => {
    expect(plan.updates).toEqual([{ ...datasetDoc, files: ['Sunrise-1.zip', 'Sunrise-1.state.json', 'Sunrise-Reading-2.csv', 'Sunrise-Reading-2.state.json'] }])
  })

  it('records a single-form export with the group taken from dbName, sanitized or not', () => {
    expect(plan.creates).toContainEqual({ type: 'csv', groupId: 'group-harbour', files: ['Harbour-Maths-3.csv', 'Harbour-Maths-3.state.json'], dateCreated: Date.parse('2026-10-01T00:00:00.000Z'), backfilled: true })
  })

  it('records a group dataset whose doc is gone as one type csv doc for its group', () => {
    expect(plan.creates).toContainEqual(expect.objectContaining({ type: 'csv', groupId: 'group-harbour', files: ['Orphan-4.zip', 'Orphan-4.state.json', 'Orphan-Form-5.csv', 'Orphan-Form-5.state.json'] }))
  })

  it('records an all-groups export as one allGroups doc with every group zip and per-form CSV', () => {
    const all = plan.creates.find(doc => doc.allGroups)
    expect(all).toMatchObject({ type: 'csv-all-groups', allGroups: true, backfilled: true })
    expect(all.groupId).toBeUndefined()
    expect(all.files).toEqual(['monthly.zip', 'monthly.json', 'csv-data-sets-monthly-group-sunrise.zip', 'csv-data-sets-monthly-group-sunrise.state.json', 'Sunrise-Writing-6.csv', 'Sunrise-Writing-6.state.json'])
  })

  it('does not record a per-form CSV of a dataset again as a single-form export', () => {
    const everyName = plan.creates.flatMap(doc => doc.files)
    expect(everyName.filter(name => name === 'Sunrise-Reading-2.csv')).toHaveLength(0)
    expect(everyName.filter(name => name === 'Sunrise-Writing-6.csv')).toHaveLength(1)
  })

  it('skips a state file with no group, and reports it', () => {
    expect(plan.creates.flatMap(doc => doc.files)).not.toContain('NoGroup-7.csv')
    expect(plan.skipped).toEqual(['NoGroup-7.state.json'])
  })

  it('writes nothing on a second run', () => {
    const after = [...plan.updates, ...plan.creates.map((doc, i) => ({ _id: `n${i}`, ...doc }))]
    const again = planBackfill({ stateFiles, docs: after })
    expect(again.updates).toEqual([])
    expect(again.creates).toEqual([])
  })
})

describe('run', () => {
  it('records nothing and does not fail on a site that has no /csv directory yet', async () => {
    jest.resetModules()
    const bulkDocs = jest.fn()
    jest.doMock('../util/csv-files.js', () => ({ CSV_DATASETS: { allDocs: async () => ({ rows: [] }), bulkDocs } }))
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    const plan = await require('./backfill-csv-files.js').run({ write: true, dir: require('path').join(require('os').tmpdir(), 'no-such-csv-dir-18') })
    log.mockRestore()
    expect(plan.creates).toEqual([])
    expect(bulkDocs).not.toHaveBeenCalled()
  })
})

describe('run reports failures', () => {
  const fsx = require('fs-extra')
  const os = require('os')
  const p = require('path')
  async function runIn (files, bulkResult) {
    const dir = await fsx.mkdtemp(p.join(os.tmpdir(), 'csv-backfill-'))
    for (const [name, text] of Object.entries(files)) { await fsx.writeFile(p.join(dir, name), text) }
    jest.resetModules()
    const bulkDocs = jest.fn(async (docs) => docs.map((d, i) => bulkResult(d, i)))
    jest.doMock('../util/csv-files.js', () => ({ CSV_DATASETS: { allDocs: async () => ({ rows: [] }), bulkDocs } }))
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      return await require('./backfill-csv-files.js').run({ write: true, dir })
    } finally {
      log.mockRestore()
      await fsx.remove(dir)
    }
  }
  const harbour = JSON.stringify(stateFiles['Harbour-Maths-3.state.json'])

  it('counts a refused write', async () => {
    const plan = await runIn({ 'Harbour-Maths-3.state.json': harbour }, () => ({ id: 'x', error: 'conflict', reason: 'Document update conflict.' }))
    expect(plan.failed).toBe(1)
  })

  it('counts a state file it cannot read', async () => {
    const plan = await runIn({ 'Broken-9.state.json': '{not json' }, () => ({ ok: true }))
    expect(plan.failed).toBe(1)
  })

  it('ADMIT: a clean write reports no failures', async () => {
    const plan = await runIn({ 'Harbour-Maths-3.state.json': harbour }, (d) => ({ ok: true, id: 'new' }))
    expect(plan.failed).toBe(0)
    expect(plan.creates).toHaveLength(1)
  })
})
