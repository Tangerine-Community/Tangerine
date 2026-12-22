/**
 * The sanitized (PII) export must not carry an `identifier` input, even one a hook adds
 * (the class hook's `sr_<field>` columns). Uses the real module loader and class hook.
 */

process.env.T_MODULES = "['class']"

const CONTENT = '/tangerine/client/content/groups'

jest.mock('fs-extra', () => {
  const real = jest.requireActual('fs-extra')
  return {
    ...real,
    readFile: jest.fn(async (p, enc) => {
      const files = global.mockGroupFiles || {}
      if (files[p] !== undefined) return files[p]
      const err = new Error(`ENOENT: ${p}`)
      err.code = 'ENOENT'
      throw err
    })
  }
})
jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const { generateFlatResponse, explodeTeachRegister } = require('./index.js')

const REGISTRATION = `
<tangy-form id="student-registration">
  <tangy-form-item id="item1">
    <template>
      <tangy-input name="student_name" identifier="" required="" show-if="getValue('x') > 2" label="Jina"></tangy-input>
      <tangy-input identifier name="student_surname" label="Jina la ukoo"></tangy-input>
      <tangy-input name="phone" label="Simu"></tangy-input>
      <tangy-input name="classId" type="hidden"></tangy-input>
    </template>
  </tangy-form-item>
</tangy-form>`

function groupFiles (groupId, { withForms = true } = {}) {
  const files = {
    [`${CONTENT}/${groupId}/app-config.json`]: JSON.stringify({
      teachProperties: { studentRegistrationFields: ['student_name', 'student_surname', 'classId', 'phone'] }
    })
  }
  if (withForms) {
    files[`${CONTENT}/${groupId}/forms.json`] = JSON.stringify([
      { id: 'student-registration', src: './assets/student-registration/form.html' },
      { id: 'f1', src: './assets/f1/form.html' }
    ])
    files[`${CONTENT}/${groupId}/student-registration/form.html`] = REGISTRATION
    files[`${CONTENT}/${groupId}/f1/form.html`] = '<tangy-form id="f1"><tangy-form-item id="i1"></tangy-form-item></tangy-form>'
  }
  return files
}

function assessment () {
  return {
    _id: 'r1',
    type: 'response',
    form: { id: 'f1' },
    items: [{ id: 'i1', inputs: [{ name: 'score', value: '7', tagName: 'TANGY-INPUT', required: true }] }],
    metadata: {
      studentRegistrationDoc: { id: 'st1', student_name: 'Amina', student_surname: 'Juma', classId: 'c1', phone: '0777' }
    }
  }
}

describe('sanitized export drops identifier columns a hook adds', () => {
  afterEach(() => { delete global.mockGroupFiles })

  it('the normal export keeps the registration columns (the admit case)', async () => {
    global.mockGroupFiles = groupFiles('group-a')
    const flat = await generateFlatResponse(assessment(), false, 'group-a')
    expect(flat).toMatchObject({
      sr_student_name: 'Amina', sr_student_surname: 'Juma', sr_phone: '0777',
      sr_student_id: 'st1', sr_classId: 'c1', 'f1.i1.score': '7'
    })
  })

  it('the sanitized export drops every sr_ column whose input is marked identifier, and keeps the rest', async () => {
    global.mockGroupFiles = groupFiles('group-b')
    const flat = await generateFlatResponse(assessment(), true, 'group-b')
    expect({ name: 'sr_student_name' in flat, surname: 'sr_student_surname' in flat })
      .toEqual({ name: false, surname: false })
    expect(flat).toMatchObject({ sr_phone: '0777', sr_student_id: 'st1', sr_classId: 'c1', 'f1.i1.score': '7' })
  })

  // A response keeps the flags its form had when it was saved. On the rig, 415 of 425 sanitized SEF
  // registration rows still held the child's name because the records predate the marking.
  const oldRegistration = () => ({
    _id: 'reg1', type: 'response', form: { id: 'student-registration' },
    items: [{ id: 'item1', inputs: [
      { name: 'student_name', value: 'Amina', tagName: 'TANGY-INPUT', required: true },
      { name: 'phone', value: '0777', tagName: 'TANGY-INPUT', required: true }
    ] }]
  })

  it('an old registration record keeps its name in the normal export (the admit case)', async () => {
    global.mockGroupFiles = groupFiles('group-d')
    const flat = await generateFlatResponse(oldRegistration(), false, 'group-d')
    expect(flat['student-registration.item1.student_name']).toBe('Amina')
  })

  it('drops an old registration record\'s own name input, which carries no identifier flag, from the sanitized export', async () => {
    global.mockGroupFiles = groupFiles('group-e')
    const flat = await generateFlatResponse(oldRegistration(), true, 'group-e')
    expect('student-registration.item1.student_name' in flat).toBe(false)
    expect(flat['student-registration.item1.phone']).toBe('0777')
  })

  it('drops the name a Teach register item carries from its sanitized per-student row', async () => {
    global.mockGroupFiles = groupFiles('group-f')
    const register = {
      _id: 'att1', classId: 'c1', reportDate: '2026-09-29',
      attendanceList: [{ id: 'st1', student_name: 'Amina', student_surname: 'Juma', classId: 'c1', absent: true }]
    }
    const [row] = await explodeTeachRegister(register, 'attendanceList', { get: jest.fn() }, 'group-f', true)
    expect({ name: 'student_name' in row, surname: 'student_surname' in row }).toEqual({ name: false, surname: false })
    expect(row).toMatchObject({ absent: true, sr_student_id: 'st1', sr_classId: 'c1', reportDate: '2026-09-29' })
  })

  it('fails closed: with no readable form definitions, the sanitized export keeps none of the hook columns', async () => {
    global.mockGroupFiles = groupFiles('group-c', { withForms: false })
    const flat = await generateFlatResponse(assessment(), true, 'group-c')
    expect(Object.keys(flat).filter(k => k.startsWith('sr_'))).toEqual([])
    expect(flat['f1.i1.score']).toBe('7')
  })
})
