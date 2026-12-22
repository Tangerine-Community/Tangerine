/**
 * POST /editor/file/save: a failing stat is not a missing file (only ENOENT means new, else the stale-write
 * guard is skipped); a failed post-write stat must reach the log (version:null turns the guard off).
 */
jest.mock('tangy-log', () => ({ log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }))
jest.mock('fs-extra')
jest.mock('./editor-presence.js')

const fs = require('fs-extra')
const { log } = require('tangy-log')
const presence = require('./editor-presence.js')
const save = require('./editor-file-save.js')

const run = (body) => {
  const res = { statusCode: 200, body: undefined, status (c) { this.statusCode = c; return this }, send (b) { this.body = b; return this } }
  return Promise.resolve(save({ body, authorizedGroupId: 'group-a', user: { name: 'me' } }, res)).then(() => res)
}
const errno = (code) => Object.assign(new Error(code), { code })
const body = { filePath: './app-config.json', fileContents: '{}', baseVersion: 1000 }

beforeEach(() => {
  jest.clearAllMocks()
  presence.primaryEditor.mockReturnValue(null)
  presence.primaryGroupEditor.mockReturnValue(null)
  fs.outputFile.mockResolvedValue(undefined)
})

it('ADMIT: an unchanged file is written and its new version returned', async () => {
  fs.stat.mockResolvedValue({ mtimeMs: 1000 })
  const res = await run(body)
  expect(res.body).toEqual({ status: 'ok', version: 1000 })
  expect(fs.outputFile).toHaveBeenCalled()
})

it('ADMIT: a file that does not exist yet (ENOENT) is created', async () => {
  fs.stat.mockRejectedValueOnce(errno('ENOENT')).mockResolvedValue({ mtimeMs: 2000 })
  const res = await run(body)
  expect(res.body.status).toBe('ok')
  expect(fs.outputFile).toHaveBeenCalled()
})

it('a stat that fails for another reason refuses the write instead of skipping the guard', async () => {
  fs.stat.mockRejectedValue(errno('EACCES'))
  const res = await run(body)
  expect(res.statusCode).toBe(500)
  expect(fs.outputFile).not.toHaveBeenCalled()
})

it('a failed version stat after the write reaches the log', async () => {
  fs.stat.mockResolvedValueOnce({ mtimeMs: 1000 }).mockRejectedValueOnce(errno('EIO'))
  const res = await run(body)
  expect(res.body).toEqual({ status: 'ok', version: null })
  expect(log.error).toHaveBeenCalled()
})
