/**
 * deleteReportingChildren clears a register's old per-student CSV rows. Only a missing reporting
 * database (404) is "nothing to clean up"; every other failure, including per-row bulkDocs errors, must surface.
 */
jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({ log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }, clog: jest.fn() }))

const { deleteReportingChildren } = require('./index.js')

function db ({ allDocs, bulkDocs } = {}) {
  const deleted = []
  return {
    deleted,
    allDocs: allDocs || (async () => ({ rows: [{ id: 'reg1', value: { rev: '1-a' } }, { id: 'reg1-s1', value: { rev: '1-b' } }] })),
    bulkDocs: bulkDocs || (async (docs) => { deleted.push(...docs); return docs.map(d => ({ ok: true, id: d._id })) })
  }
}
const fault = (status) => async () => { throw Object.assign(new Error('couch'), { status }) }

it('ADMIT: deletes the register row and every per-student child', async () => {
  const d = db()
  await deleteReportingChildren(d, 'reg1')
  expect(d.deleted.map(x => x._id)).toEqual(['reg1', 'reg1-s1'])
  expect(d.deleted.every(x => x._deleted)).toBe(true)
})

it('ADMIT: a missing reporting database is nothing to clean up', async () => {
  await expect(deleteReportingChildren(db({ allDocs: fault(404) }), 'reg1')).resolves.toBeUndefined()
})

it('a failed listing throws instead of leaving orphans in silence', async () => {
  await expect(deleteReportingChildren(db({ allDocs: fault(500) }), 'reg1')).rejects.toBeTruthy()
})

it('a per-row bulkDocs error throws', async () => {
  const d = db({ bulkDocs: async (docs) => docs.map(x => ({ id: x._id, error: 'conflict' })) })
  await expect(deleteReportingChildren(d, 'reg1')).rejects.toThrow(/reg1/)
})
