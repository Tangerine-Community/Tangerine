/**
 * Participants (#3279) and user profiles (#3490) reach MySQL as rows.
 * The knex fake keeps tables in memory and enforces MySQL's rules: column names ignore case, and a database name is required.
 */
const GROUP = 'group-l'

const mockDb = { tables: {} }

jest.mock('fs-extra', () => ({
  ...jest.requireActual('fs-extra'),
  readFile: jest.fn(async (p) => { throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }) })
}))
jest.mock('knex', () => () => {
  const fail = (code, message) => { throw Object.assign(new Error(message), { code, sqlMessage: message }) }
  const tableOf = (database, name) => {
    if (!database) fail('ER_WRONG_DB_NAME', "Incorrect database name ''")
    return `${database}.${name}`
  }
  const addColumn = (table, name) => {
    if (table.columns.some(c => c.toLowerCase() === name.toLowerCase())) fail('ER_DUP_FIELDNAME', `Duplicate column name '${name}'`)
    table.columns.push(name)
  }
  const builder = (table) => {
    const chain = new Proxy({}, { get: () => () => chain })
    return new Proxy({}, { get: (_, type) => (name) => { if (type !== 'engine') { addColumn(table, name) } return chain } })
  }
  const k = (qualified) => ({
    insert: (data) => ({
      onConflict: (primaryKey) => ({
        merge: async () => {
          const table = mockDb.tables[qualified]
          const names = Object.keys(data).map(c => c.toLowerCase())
          if (new Set(names).size !== names.length) fail('ER_FIELD_SPECIFIED_TWICE', 'Column specified twice')
          const unknown = names.find(n => !table.columns.some(c => c.toLowerCase() === n))
          if (unknown) fail('ER_BAD_FIELD_ERROR', `Unknown column '${unknown}'`)
          const stored = table.rows.find(r => r[primaryKey] === data[primaryKey])
          if (stored) { Object.assign(stored, data) } else { table.rows.push({ ...data }) }
        }
      })
    })
  })
  k.raw = async (sql, params) => {
    if (sql.startsWith('SELECT COUNT')) return [[{ CNT: mockDb.tables[params.join('.')] ? 1 : 0 }]]
    const show = sql.match(/^SHOW COLUMNS IN `(.*)` FROM `(.*)`$/)
    return [show ? mockDb.tables[tableOf(show[2], show[1])].columns.map(Field => ({ Field })) : []]
  }
  k.schema = {
    createTable: async (qualified, define) => {
      const table = { columns: [], rows: [] }
      const [database, name] = qualified.split('.')
      tableOf(database, name)
      define(builder(table))
      mockDb.tables[qualified] = table
    },
    withSchema: (database) => ({ alterTable: async (name, define) => define(builder(mockDb.tables[tableOf(database, name)])) })
  }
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
const save = (doc) => mysqlJs.hooks.reportingOutputs({ doc, sourceDb })
const rows = (table) => mockDb.tables[`groupl.${table}`].rows
const input = (name, value) => ({ name, value, tagName: 'TANGY-INPUT' })
const response = (_id, formId, sections, more = {}) => ({
  _id, collection: 'TangyFormResponse', type: 'response', form: { id: formId, title: formId }, groupId: GROUP,
  items: sections.map((inputs, i) => ({ id: `item_${i + 1}`, inputs })), ...more
})
const caseWith = (_id, participants) => ({
  _id, collection: 'TangyFormResponse', type: 'case', form: { id: 'case', title: 'case' }, groupId: GROUP, items: [], events: [], participants
})

beforeEach(() => { mockDb.tables = {} })

describe('participants (#3279)', () => {
  it('saves a participant', async () => {
    await save(caseWith('case-1', [{ id: 'p1', caseRoleId: 'child', data: { first_name: 'Ana' } }]))
    expect(rows('participant')).toEqual([expect.objectContaining({ participantID: 'p1', CaseID: 'case-1', first_name: 'Ana' })])
  })

  it.each(['participantId', 'participantID', 'participantid'])('saves a participant whose own data has %s', async (name) => {
    await save(caseWith('case-1', [{ id: 'p1', caseRoleId: 'child', data: { [name]: 'study-7', first_name: 'Ana' } }]))
    expect(rows('participant')).toHaveLength(1)
    expect(Object.values(rows('participant')[0])).toEqual(expect.arrayContaining(['study-7', 'p1', 'Ana']))
  })

  it('saves a response of a participant when the form also asks for participantId', async () => {
    await save(response('r1', 'visit', [[input('participantId', 'p1'), input('weight', '12')]], { participantId: 'p1', caseId: 'case-1' }))
    expect(rows('visit')).toEqual([expect.objectContaining({ ID: 'r1', weight: '12' })])
  })

  it.failing('KNOWN BUG: keeps two people whose own data has the same participantID', async () => {
    await save(caseWith('case-1', [{ id: 'p1', caseRoleId: 'child', data: { participantID: 'study-7' } }]))
    await save(caseWith('case-2', [{ id: 'p2', caseRoleId: 'child', data: { participantID: 'study-7' } }]))
    expect(rows('participant')).toHaveLength(2)
  })
})

describe('questions with the same name in one form (#3279)', () => {
  it.failing.each([
    ['in two sections', [[input('age', 'first')], [input('age', 'second')]]],
    ['differing only by case', [[input('age', 'first'), input('Age', 'second')]]]
  ])('KNOWN BUG: keeps both answers, %s', async (_label, sections) => {
    await save(response('r1', 'visit', sections))
    expect(Object.values(rows('visit')[0])).toEqual(expect.arrayContaining(['first', 'second']))
  })
})

describe('user profiles (#3490)', () => {
  it.each([['with a group ID', GROUP], ['with an empty group ID', ''], ['with no group ID', undefined]])('saves a profile %s', async (_label, groupId) => {
    await save(response('u1', 'user-profile', [[input('first_name', 'Ana')]], { groupId }))
    expect(rows('user_profile')).toEqual([expect.objectContaining({ ID: 'u1', first_name: 'Ana' })])
  })

  it('updates the same row when the profile is saved again', async () => {
    await save(response('u1', 'user-profile', [[input('role', 'teacher')]]))
    await save(response('u1', 'user-profile', [[input('role', 'coach')]]))
    expect(rows('user_profile')).toEqual([expect.objectContaining({ ID: 'u1', role: 'coach' })])
  })
})
