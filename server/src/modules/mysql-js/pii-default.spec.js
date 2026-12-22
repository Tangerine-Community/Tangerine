/**
 * mysql-js has no PII switch, so it must never write an `identifier` input (own, pre-marking, hook-copied `sr_<field>`, register item name).
 * Real reportingOutputs, module loader and class hook; only knex, CouchDB and content files are faked.
 */

process.env.T_MODULES = "['class']"

const CONTENT = '/tangerine/client/content/groups'
const GROUP = 'group-m'

global.mockGroupFiles = {}
global.mockInserts = []

jest.mock('fs-extra', () => {
  const real = jest.requireActual('fs-extra')
  return {
    ...real,
    readFile: jest.fn(async (p) => {
      if (global.mockGroupFiles[p] !== undefined) return global.mockGroupFiles[p]
      const err = new Error(`ENOENT: ${p}`); err.code = 'ENOENT'; throw err
    })
  }
})
// mysql-js reads app-config through core fs for the register allowlist.
jest.mock('fs', () => {
  const real = jest.requireActual('fs')
  return {
    ...real,
    readFile: (p, enc, cb) => {
      if (typeof global.mockGroupFiles[p] === 'string') return cb(null, global.mockGroupFiles[p])
      return real.readFile(p, enc, cb)
    }
  }
})
jest.mock('knex', () => () => {
  const k = (table) => ({
    insert: (data) => ({ onConflict: () => ({ merge: async () => { global.mockInserts.push({ table, data }) } }) }),
    where: () => ({ del: async () => 0 })
  })
  k.raw = async (sql) => (sql.startsWith('SELECT COUNT') ? [[{ CNT: 1 }]] : [[]])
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
jest.mock('../index.js', () => {
  const real = jest.requireActual('../index.js')
  return (dir) => {
    const modules = real(dir)
    modules.getLocationLists = async () => []
    return modules
  }
})

const mysqlJs = require('./index.js')

const REGISTRATION = `
<tangy-form id="student-registration"><tangy-form-item id="item1"><template>
  <tangy-input name="student_name" identifier="" required=""></tangy-input>
  <tangy-input identifier name="student_surname"></tangy-input>
  <tangy-input name="phone"></tangy-input>
</template></tangy-form-item></tangy-form>`

function contentFiles ({ withForms = true, group = GROUP } = {}) {
  const files = {
    [`${CONTENT}/${group}/app-config.json`]: JSON.stringify({
      teachProperties: { studentRegistrationFields: ['student_name', 'student_surname', 'classId', 'phone'] }
    })
  }
  if (withForms) {
    files[`${CONTENT}/${group}/forms.json`] = JSON.stringify([
      { id: 'student-registration', src: './assets/student-registration/form.html' },
      { id: 'f1', src: './assets/f1/form.html' }
    ])
    files[`${CONTENT}/${group}/student-registration/form.html`] = REGISTRATION
    files[`${CONTENT}/${group}/f1/form.html`] = '<tangy-form id="f1"></tangy-form>'
  }
  return files
}

const sourceDbFor = (group) => ({
  name: group,
  get: async () => ({
    _id: 'st1', form: { id: 'student-registration' },
    items: [{ id: 'item1', inputs: [{ name: 'student_name', value: 'Amina' }, { name: 'phone', value: '0777' }] }]
  })
})

async function exported (doc, group = GROUP) {
  global.mockInserts = []
  await mysqlJs.hooks.reportingOutputs({ doc, sourceDb: sourceDbFor(group) })
  expect(global.mockInserts.length).toBeGreaterThan(0)
  return global.mockInserts.map(i => i.data)
}

const nameKeys = (row) => Object.keys(row).filter(k => /student_(sur)?name/i.test(k))

describe('mysql-js never writes identifier inputs', () => {
  beforeEach(() => { global.mockGroupFiles = contentFiles() })

  it('an assessment row keeps its score and non-PII sr_ columns but no sr_ name', async () => {
    const [row] = await exported({
      _id: 'r1', type: 'response', groupId: GROUP, form: { id: 'f1', title: 'F1' },
      items: [{ id: 'i1', inputs: [{ name: 'score', value: '7', tagName: 'TANGY-INPUT', required: true }] }],
      metadata: { studentRegistrationDoc: { id: 'st1', student_name: 'Amina', student_surname: 'Juma', classId: 'c1', phone: '0777' } }
    })
    expect(nameKeys(row)).toEqual([])
    expect(row).toMatchObject({ score: '7', sr_phone: '0777', sr_student_id: 'st1', sr_classid: 'c1' })
  })

  it('an old registration record, saved before the marking, keeps its phone but not its name', async () => {
    const [row] = await exported({
      _id: 'reg1', type: 'response', groupId: GROUP, form: { id: 'student-registration', title: 'Reg' },
      items: [{ id: 'item1', inputs: [
        { name: 'student_name', value: 'Amina', tagName: 'TANGY-INPUT', required: true },
        { name: 'phone', value: '0777', tagName: 'TANGY-INPUT', required: true }
      ] }]
    })
    expect(nameKeys(row)).toEqual([])
    expect(row.phone).toBe('0777')
  })

  it('a Teach register row keeps the measurement and keys but not the name its item carries', async () => {
    const [row] = await exported({
      _id: 'att1', type: 'attendance', groupId: GROUP, form: { id: 'attendance' }, classId: 'c1', reportDate: '2026-09-29',
      attendanceList: [{ id: 'st1', student_name: 'Amina', student_surname: 'Juma', classId: 'c1', phone: '0777', absent: true }]
    })
    expect(nameKeys(row)).toEqual([])
    expect(row).toMatchObject({ absent: true, sr_student_id: 'st1', sr_classid: 'c1', sr_phone: '0777', registerid: 'att1' })
  })

  it('fails closed: with no readable form definitions, no hook column and no register item field is written', async () => {
    // Its own group: names read for GROUP are cached for 60s.
    global.mockGroupFiles = contentFiles({ withForms: false, group: 'group-m2' })
    const [assessment] = await exported({
      _id: 'r2', type: 'response', groupId: 'group-m2', form: { id: 'f1', title: 'F1' },
      items: [{ id: 'i1', inputs: [{ name: 'score', value: '7', tagName: 'TANGY-INPUT', required: true }] }],
      metadata: { studentRegistrationDoc: { id: 'st1', student_name: 'Amina', classId: 'c1' } }
    }, 'group-m2')
    expect(Object.keys(assessment).filter(k => k.startsWith('sr_'))).toEqual([])
    expect(assessment.score).toBe('7')
    const [register] = await exported({
      _id: 'att2', type: 'attendance', groupId: 'group-m2', form: { id: 'attendance' }, classId: 'c1', reportDate: '2026-09-29',
      attendanceList: [{ id: 'st1', student_name: 'Amina', classId: 'c1', absent: true }]
    }, 'group-m2')
    expect(nameKeys(register)).toEqual([])
    expect(register).toMatchObject({ sr_student_id: 'st1', registerid: 'att2' })
  })
})
