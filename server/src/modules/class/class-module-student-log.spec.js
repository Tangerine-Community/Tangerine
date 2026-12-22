/**
 * The class module must ship the eval log (`student-log`) with every group: the form asset, a forms.json entry,
 * and `teachProperties.evalLog` (which arms the change feed). Push-only by default; pull is an explicit opt-in.
 */

const realFs = require('fs')
const path = require('path')

const MODULE_DIR = __dirname

function readJson (name) {
  return JSON.parse(realFs.readFileSync(path.join(MODULE_DIR, name), 'utf8'))
}

function entryFor (forms, id) {
  return forms.filter(f => f && f.id === id)[0] || null
}

describe('class module ships the eval log (student-log)', () => {

  it('registers student-log in forms-sp1.json', () => {
    const entry = entryFor(readJson('forms-sp1.json'), 'student-log')
    expect(entry).not.toBeNull()
    expect(entry.src).toBe('./assets/student-log/form.html')
    expect(entry.listed).toBe(false)
    expect(entry.archived).toBe(true)
  })

  it('registers student-log in forms-sp2.json', () => {
    const entry = entryFor(readJson('forms-sp2.json'), 'student-log')
    expect(entry).not.toBeNull()
    expect(entry.src).toBe('./assets/student-log/form.html')
    expect(entry.listed).toBe(false)
    expect(entry.archived).toBe(true)
  })

  // The whole point of the forms.json entry: without couchdbSyncSettings the rows are
  // written locally and never leave the tablet.
  it('gives student-log the same push-only couchdb settings as every other form it ships', () => {
    const forms = readJson('forms-sp2.json')
    const log = entryFor(forms, 'student-log')
    expect(log).not.toBeNull()
    expect(log.couchdbSyncSettings).toEqual({
      enabled: true, push: true, pull: false, filterByLocation: true
    })
    // Consistency is the assertion, not the literal: if the module's default for its other
    // forms ever changes, this should fail rather than silently leave the log behind.
    const sibling = entryFor(forms, 'attendance')
    expect(log.couchdbSyncSettings).toEqual(sibling.couchdbSyncSettings)
  })

  // The hook copies the module directory wholesale, so the asset only has to exist here.
  it('ships the student-log form asset the entry points at', () => {
    const formPath = path.join(MODULE_DIR, 'student-log', 'form.html')
    expect(realFs.existsSync(formPath)).toBe(true)
    expect(realFs.readFileSync(formPath, 'utf8').length).toBeGreaterThan(0)
  })
})

describe('class module groupNew arms the eval log', () => {

  let fs

  function loadHook () {
    jest.resetModules()
    jest.doMock('fs-extra')
    jest.doMock('tangy-log', () => ({ clog: () => {} }))
    // forms.json is written through the single forms-list writer; capture what it is handed.
    jest.doMock('../../forms/forms-list.js', () => ({ writeFormsList: jest.fn() }))
    fs = require('fs-extra')
    fs.copy.mockResolvedValue(undefined)
    fs.writeFile.mockResolvedValue(undefined)
    fs.readFile.mockImplementation(async (p) => {
      // The module's own forms file, read from the container path; and the new group's
      // forms.json, which starts as whatever the content set shipped.
      if (String(p).indexOf('/modules/class/') !== -1) {
        return realFs.readFileSync(path.join(MODULE_DIR, path.basename(String(p))), 'utf8')
      }
      return '[]'
    })
    return require('./index.js').hooks.groupNew
  }

  it('sets teachProperties.evalLog so the change feed arms', async () => {
    const groupNew = loadHook()
    const appConfig = { syncProtocol: '2' }
    await groupNew({ groupName: 'group-x', appConfig })
    expect(appConfig.teachProperties).toBeDefined()
    expect(appConfig.teachProperties.evalLog).toBe(true)
  })

  // A content set that already configures Teach must keep its settings. Assigning a
  // fresh object here would erase studentRegistrationFields, units, testingDueDays and
  // everything else Teach PCE ships.
  it('merges into an existing teachProperties rather than replacing it', async () => {
    const groupNew = loadHook()
    const appConfig = {
      syncProtocol: '2',
      teachProperties: { testingDueDays: 7, studentRegistrationFields: ['id', 'name'] }
    }
    await groupNew({ groupName: 'group-x', appConfig })
    expect(appConfig.teachProperties.evalLog).toBe(true)
    expect(appConfig.teachProperties.testingDueDays).toBe(7)
    expect(appConfig.teachProperties.studentRegistrationFields).toEqual(['id', 'name'])
  })

  // A group that opted out explicitly stays opted out — the module supplies a default, it
  // does not overrule the content set.
  it('does not overrule a content set that turned the eval log off', async () => {
    const groupNew = loadHook()
    const appConfig = { syncProtocol: '2', teachProperties: { evalLog: false } }
    await groupNew({ groupName: 'group-x', appConfig })
    expect(appConfig.teachProperties.evalLog).toBe(false)
  })

  it('concatenates student-log into the new group forms.json', async () => {
    const groupNew = loadHook()
    await groupNew({ groupName: 'group-x', appConfig: { syncProtocol: '2' } })
    const { writeFormsList } = require('../../forms/forms-list.js')
    const written = writeFormsList.mock.calls[0][1]
    expect(written.map(f => f.id)).toContain('student-log')
  })
})
