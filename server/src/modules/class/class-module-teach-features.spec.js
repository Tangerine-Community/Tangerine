/**
 * A new class-module group turns on Attendance, Behavior and Scores with an editable attendance date,
 * and ships the behavior form in forms.json. A content set's own values win.
 */

const realFs = require('fs')
const path = require('path')

const MODULE_DIR = __dirname

describe('class module turns on the Teach features', () => {

  function loadHook () {
    jest.resetModules()
    jest.doMock('fs-extra')
    jest.doMock('tangy-log', () => ({ clog: () => {} }))
    jest.doMock('../../forms/forms-list.js', () => ({ writeFormsList: jest.fn() }))
    const fs = require('fs-extra')
    fs.copy.mockResolvedValue(undefined)
    fs.readFile.mockImplementation(async (p) => {
      if (String(p).indexOf('/modules/class/') !== -1) {
        return realFs.readFileSync(path.join(MODULE_DIR, path.basename(String(p))), 'utf8')
      }
      return '[]'
    })
    return require('./index.js').hooks.groupNew
  }

  it('enables attendance, behavior and scores with an editable date', async () => {
    const groupNew = loadHook()
    const appConfig = { syncProtocol: '2' }
    await groupNew({ groupName: 'group-x', appConfig })
    expect(appConfig.teachProperties).toMatchObject({
      useAttendanceFeature: true,
      useBehaviorFeature: true,
      useScoresFeature: true,
      editableAttendanceDate: true
    })
  })

  it('keeps a content set that turned a feature off', async () => {
    const groupNew = loadHook()
    const appConfig = { syncProtocol: '2', teachProperties: { useScoresFeature: false } }
    await groupNew({ groupName: 'group-x', appConfig })
    expect(appConfig.teachProperties.useScoresFeature).toBe(false)
    expect(appConfig.teachProperties.useBehaviorFeature).toBe(true)
  })

  it.each(['forms-sp1.json', 'forms-sp2.json'])('%s lists attendance, scores and the behavior form', (name) => {
    const ids = JSON.parse(realFs.readFileSync(path.join(MODULE_DIR, name), 'utf8')).map(f => f.id)
    expect(ids).toEqual(expect.arrayContaining(['attendance', 'scores', 'form-internal-behaviour']))
  })
})
