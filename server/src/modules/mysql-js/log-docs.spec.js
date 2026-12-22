/**
 * Teach's `student-log` and `placement-log` docs must land as rows in a `formID_sanitized` table,
 * and no stray hyphenated table may be created. Only knex, CouchDB and content files are faked.
 */

const GROUP = 'group-l'

global.mockInserts = []
global.mockTableChecks = []

jest.mock('fs-extra', () => {
  const real = jest.requireActual('fs-extra')
  return {
    ...real,
    readFile: jest.fn(async (p) => { const err = new Error(`ENOENT: ${p}`); err.code = 'ENOENT'; throw err })
  }
})
jest.mock('knex', () => () => {
  const k = (table) => ({
    insert: (data) => ({ onConflict: () => ({ merge: async () => { global.mockInserts.push({ table, data }) } }) }),
    where: () => ({ del: async () => 0 })
  })
  k.raw = async (sql, params) => {
    if (sql.startsWith('SELECT COUNT')) { global.mockTableChecks.push(params[1]); return [[{ CNT: 1 }]] }
    return [[]]
  }
  k.schema = { createTable: async () => {}, withSchema: () => ({ alterTable: async () => {} }) }
  k.destroy = async () => {}
  return k
})
jest.mock('../../db.js', () => jest.fn(function () { return { get: async () => ({ exclusions: [] }) } }))
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const mysqlJs = require('./index.js')

const sourceDb = { name: GROUP, get: async () => { throw Object.assign(new Error('missing'), { status: 404 }) } }

async function exported (doc) {
  global.mockInserts = []
  global.mockTableChecks = []
  await mysqlJs.hooks.reportingOutputs({ doc, sourceDb })
  return global.mockInserts
}

const input = (name, value) => ({ name, value, tagName: 'TANGY-INPUT' })

// MySQL column names ignore case, so `studentId` (doc field) and `studentid` (lowercased input) in one
// INSERT fail the whole row with ER_FIELD_SPECIFIED_TWICE. The knex mock cannot see that; assert it.
const caseDuplicates = (row) => {
  const seen = {}
  return Object.keys(row).filter(k => { const l = k.toLowerCase(); const dup = l in seen; seen[l] = true; return dup })
}

describe('mysql-js exports Teach log docs', () => {
  it('writes a student-log doc as a row in student_log', async () => {
    const inserts = await exported({
      _id: 'student-log_st1_form-a_item1', _rev: '1-a', collection: 'TangyFormResponse', type: 'student-log',
      groupId: GROUP, form: { id: 'student-log', title: 'Student Log' },
      studentId: 'st1', classId: 'c1', curriculumId: 'form-a', itemId: 'item1', complete: true,
      items: [{ id: 'item1', inputs: [input('studentId', 'st1'), input('score', '80'), input('destinationCurriculumId', 'form-b')] }]
    })
    expect(inserts).toHaveLength(1)
    expect(inserts[0].table).toBe('groupl.student_log')
    expect(inserts[0].data).toMatchObject({ ID: 'student-log_st1_form-a_item1', score: '80', destinationcurriculumid: 'form-b' })
    expect(caseDuplicates(inserts[0].data)).toEqual([])
    const studentKey = Object.keys(inserts[0].data).find(k => k.toLowerCase() === 'studentid')
    expect(inserts[0].data[studentKey]).toBe('st1')
    expect(global.mockTableChecks).not.toContain('student-log')
  })

  it('writes a placement-log doc as a row in placement_log', async () => {
    const inserts = await exported({
      _id: 'placement-log_st1_1790000000000_1', _rev: '1-b', collection: 'TangyFormResponse', type: 'placement-log',
      groupId: GROUP, form: { id: 'placement-log', title: 'Placement Log' },
      studentId: 'st1', fromClassId: 'c1', toClassId: 'c2', groupNodeId: 'grade2-3kusimbua', complete: true,
      items: [{ id: 'item1', inputs: [input('studentId', 'st1'), input('fromClassId', 'c1'), input('toClassId', 'c2'), input('by', 'u1')] }]
    })
    expect(inserts).toHaveLength(1)
    expect(inserts[0].table).toBe('groupl.placement_log')
    expect(inserts[0].data).toMatchObject({ ID: 'placement-log_st1_1790000000000_1', by: 'u1' })
    expect(caseDuplicates(inserts[0].data)).toEqual([])
    const valueOf = (name) => inserts[0].data[Object.keys(inserts[0].data).find(k => k.toLowerCase() === name)]
    expect([valueOf('fromclassid'), valueOf('toclassid'), valueOf('studentid')]).toEqual(['c1', 'c2', 'st1'])
    expect(global.mockTableChecks).not.toContain('placement-log')
  })

  it('keeps both values when a doc field and an input differ only by case and hold different values', async () => {
    const inserts = await exported({
      _id: 'placement-log_st1_1790000000001_1', _rev: '1-c', collection: 'TangyFormResponse', type: 'placement-log',
      groupId: GROUP, form: { id: 'placement-log', title: 'Placement Log' },
      studentId: 'st1', fromClassId: 'c1', toClassId: 'c2', complete: true,
      items: [{ id: 'item1', inputs: [input('fromClassId', 'cX'), input('toClassId', 'c2')] }]
    })
    const row = inserts[0].data
    expect(caseDuplicates(row)).toEqual([])
    const fromValues = Object.keys(row).filter(k => /^fromclassid(_\d+)?$/i.test(k)).map(k => row[k]).sort()
    expect(fromValues).toEqual(['c1', 'cX'])
    // Equal values need no second column.
    expect(Object.keys(row).filter(k => /^toclassid_\d+$/i.test(k))).toEqual([])
  })

  it('still refuses a type it has no case for', async () => {
    await expect(exported({
      _id: 'x1', collection: 'TangyFormResponse', type: 'mystery', groupId: GROUP, form: { id: 'mystery' },
      items: [{ id: 'item1', inputs: [input('a', '1')] }]
    })).rejects.toThrow('No case for this type: mystery')
  })
})
