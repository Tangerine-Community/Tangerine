const fs = require('fs')
const childProcess = require('child_process')

describe('import-v2-assessment', () => {
  const argv = process.argv
  afterEach(() => { process.argv = argv; jest.restoreAllMocks(); jest.dontMock('axios') })

  it('makes the form folder without a shell command', async () => {
    const _id = 'a1; touch injected'
    jest.doMock('axios', () => ({ get: async url => ({ data: url.includes('_view') ? { rows: [] } : { _id, name: 'A' } }) }))
    const exec = jest.spyOn(childProcess, 'exec').mockImplementation((command, done) => done(null))
    const mkdir = jest.spyOn(fs, 'mkdir').mockImplementation((path, options, done) => done(null))
    jest.spyOn(fs, 'readFile').mockImplementation((path, done) => done(null, '[{"id":"a1; touch injected"}]'))
    const saved = new Promise(resolve => {
      jest.spyOn(fs, 'writeFile').mockImplementation((path, text, encoding, done) => { done(null); resolve(path) })
    })
    process.argv = ['node', 'import-v2-assessment', 'http://v2.test/db', _id, 'group-1']
    require('./import-v2-assessment.js')
    expect(await saved).toBe(`/tangerine/client/content/groups/group-1/form_${_id}/form.html`)
    expect(exec).not.toHaveBeenCalled()
    expect(mkdir.mock.calls[0][0]).toBe(`/tangerine/client/content/groups/group-1/form_${_id}/`)
  })
})
