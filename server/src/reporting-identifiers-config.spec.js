/**
 * The group's reporting-config.json `pii` list adds to the identifiers the form definitions declare.
 * It covers fields no form defines -- placement-log and student-log are written in code and carry
 * `studentName`, which reached MySQL on the SEF roster test group (measured 2026-11-24).
 */
jest.mock('fs-extra', () => ({ readFile: jest.fn() }))
const fs = require('fs-extra')
const { identifierInputNames } = require('./reporting-identifiers.js')

const files = {}
fs.readFile.mockImplementation(async (p) => {
  if (p in files) return files[p]
  const e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; throw e
})

const CONTENT = '/tangerine/client/content/groups'
beforeEach(() => { for (const k of Object.keys(files)) delete files[k] })

function group(id, { pii } = {}) {
  files[`${CONTENT}/${id}/forms.json`] = JSON.stringify([{ src: './assets/reg/form.html' }])
  files[`${CONTENT}/${id}/reg/form.html`] = '<tangy-input name="student_name" identifier></tangy-input><tangy-input name="age"></tangy-input>'
  if (pii) files[`/tangerine/groups/${id}/reporting-config.json`] = JSON.stringify({ pii })
}

it('adds the reporting-config.json pii names to the form identifiers', async () => {
  group('g1', { pii: ['studentName', 'byUsername'] })
  expect((await identifierInputNames('g1')).sort()).toEqual(['byUsername', 'studentName', 'student_name'])
})

it('admits a group with no reporting-config.json: form identifiers only, no throw', async () => {
  group('g2')
  expect(await identifierInputNames('g2')).toEqual(['student_name'])
})

// A form's own flattened columns: a location picker whose deepest level is a person exports that
// person's name as `<input>.<Level>_label`, which no input-level flag can reach without dropping
// the whole picker (school included). Coach observation forms pick the teacher this way.
const { dropIdentifierColumns } = require('./reporting-identifiers.js')
it('drops a listed column the form flattened, keeps the rest of the picker', () => {
  const flat = { _id: 'r1', 'teacher.School': 'S1', 'teacher.School_label': 'Kiongoni',
    'teacher.Teacher': 't9', 'teacher.Teacher_label': 'Asha Juma', 'teacher.Teacher_level': 'Teacher' }
  dropIdentifierColumns(flat, ['Teacher_label'])
  expect(flat).toEqual({ _id: 'r1', 'teacher.School': 'S1', 'teacher.School_label': 'Kiongoni',
    'teacher.Teacher': 't9', 'teacher.Teacher_level': 'Teacher' })
})
// A tangy-digest input flattens the teacher it read as `<input><sep>digestTeacherNo`, with the
// separator each exporter uses. The pii list names the property, so both spellings must be caught.
it.each([['.'], ['_']])('drops a digest teacher number flattened with "%s"', (sep) => {
  const flat = { _id: 'r1',
    [`f1.sec1.app_usage${sep}digestTeacherNo`]: 'teacher02',
    [`f1.sec1.app_usage${sep}digestNode`]: 'SKMS259' }
  dropIdentifierColumns(flat, ['digestTeacherNo'])
  expect(flat).toEqual({ _id: 'r1', [`f1.sec1.app_usage${sep}digestNode`]: 'SKMS259' })
})

it('unreadable definitions (null) drop nothing here: inputs were already filtered by their own flag', () => {
  const flat = { _id: 'r1', 'teacher.Teacher_label': 'x' }
  dropIdentifierColumns(flat, null)
  expect(flat).toEqual({ _id: 'r1', 'teacher.Teacher_label': 'x' })
})
