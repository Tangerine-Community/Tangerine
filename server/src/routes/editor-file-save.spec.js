/**
 * POST /editor/file/save — writes an authoring file to a group's client dir, guarded by the
 * first-opener-wins presence lock and optimistic-concurrency (baseVersion) check. fs-extra and the
 * presence registry are mocked so nothing touches disk and the lock verdicts are scripted.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('fs-extra')
jest.mock('./editor-presence.js')
jest.mock('../forms/forms-list.js', () => ({ writeFormsList: jest.fn() }))

const fs = require('fs-extra')
const presence = require('./editor-presence.js')
const save = require('./editor-file-save.js')
const { writeFormsList } = require('../forms/forms-list.js')

function mockRes () {
  return {
    statusCode: 200,
    body: undefined,
    status (c) { this.statusCode = c; return this },
    send (b) { this.body = b; return this }
  }
}
const run = (body, user = 'me') => {
  const res = mockRes()
  // The handler binds its write to `req.authorizedGroupId`; this unit test bypasses the gate, so simulate it
  // (divergence is proven in editor-file-group-scope.spec.js).
  return Promise.resolve(save({ body, authorizedGroupId: body.groupId, user: { name: user } }, res)).then(() => res)
}

beforeEach(() => {
  jest.clearAllMocks()
  presence.touch.mockImplementation(() => {})
  presence.primaryEditor.mockReturnValue(null)
  presence.primaryGroupEditor.mockReturnValue(null)
  fs.stat.mockResolvedValue({ mtimeMs: 1000 })
  fs.outputFile.mockResolvedValue(undefined)
})

describe('POST /editor/file/save', () => {
  it('writes a form file and returns ok with the new version', async () => {
    const res = await run({ groupId: 'group-A', filePath: './form-abc/form.html', fileContents: '<div>x</div>' })
    // Normalised now: the path goes through `groupClientPath`, which resolves `./` away on its way
    // to proving the result is inside the group tree. Same file, one spelling.
    expect(fs.outputFile).toHaveBeenCalledWith('/tangerine/groups/group-A/client/form-abc/form.html', '<div>x</div>')
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
    expect(presence.touch).toHaveBeenCalledWith('me', 'group-A', 'form-abc', undefined)
  })

  // Owner 2026-11-26: the editor's form parser drops an HTML comment and everything after it in the
  // same <template>, so a form.html carrying one is refused rather than stored to be lost later.
  it('refuses a form.html with an HTML comment: 400, nothing written, no lock taken', async () => {
    const res = await run({ groupId: 'group-A', filePath: './form-abc/form.html', fileContents: '<tangy-form><!-- note --><tangy-input name="a"></tangy-input></tangy-form>' })
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ status: 'error', error: 'html_comment_not_allowed' })
    expect(fs.outputFile).not.toHaveBeenCalled()
    expect(presence.touch).not.toHaveBeenCalled()
  })

  // The checks read the path the write lands on, not the body spelling: `form.html/.`, `//` and `./`
  // inside the path all write the same file (automated commit review of dd09b6364).
  it.each(['./form-abc/form.html/.', 'form-abc//form.html', './form-abc/./form.html'])('%s: still a form.html, comment refused, lock checked', async (filePath) => {
    const refused = await run({ groupId: 'group-A', filePath, fileContents: '<!-- x -->' })
    expect(refused.statusCode).toBe(400)
    presence.primaryEditor.mockReturnValue({ user: 'other', tabId: null })
    const locked = await run({ groupId: 'group-A', filePath, fileContents: '<p>x</p>' })
    expect(locked.statusCode).toBe(409)
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  it('./forms.json/. still goes through the forms-list writer and its array check', async () => {
    const res = await run({ groupId: 'group-A', filePath: './forms.json/.', fileContents: '{"not":"an array"}' })
    expect(res.statusCode).toBe(400)
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  // A passwordPolicy that does not compile is refused on save.
  it.each(['./app-config.json', 'app-config.json/.'])('%s with a passwordPolicy that does not compile: 400, nothing written', async (filePath) => {
    const res = await run({ groupId: 'group-A', filePath, fileContents: JSON.stringify({ passwordPolicy: '(' }) })
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ status: 'error', error: 'password_policy_invalid' })
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  it.each([{ passwordPolicy: '(?=.*\\d).{8,}' }, { passwordPolicy: '' }, { appName: 'x' }])('app-config.json %j saves (admit case)', async (config) => {
    const res = await run({ groupId: 'group-A', filePath: './app-config.json', fileContents: JSON.stringify(config) })
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
    expect(fs.outputFile).toHaveBeenCalled()
  })

  it('the rule check reads app-config.json only: a broken regex in another file saves', async () => {
    const res = await run({ groupId: 'group-A', filePath: './other.json', fileContents: JSON.stringify({ passwordPolicy: '(' }) })
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
  })

  it('a comment is only refused in a form.html: other files save as before (admit case)', async () => {
    const res = await run({ groupId: 'group-A', filePath: './custom-page.html', fileContents: '<!-- kept --><p>x</p>' })
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
    expect(fs.outputFile).toHaveBeenCalled()
  })

  it('refuses with 409 when another editor holds the per-form lock', async () => {
    presence.primaryEditor.mockReturnValue({ user: 'other', tabId: null })
    const res = await run({ groupId: 'group-A', filePath: './form-abc/form.html', fileContents: 'x' })
    expect(res.statusCode).toBe(409)
    expect(res.body.status).toBe('locked')
    expect(res.body.lockedBy).toBe('other')
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  it('allows the same user in the same tab (they are their own primary)', async () => {
    presence.primaryEditor.mockReturnValue({ user: 'me', tabId: 't1' })
    const res = await run({ groupId: 'group-A', filePath: './form-abc/form.html', fileContents: 'x', tabId: 't1' })
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
    expect(fs.outputFile).toHaveBeenCalled()
  })

  it('refuses a structural forms.json mutation when another editor is the group primary', async () => {
    presence.primaryGroupEditor.mockReturnValue({ user: 'other', tabId: null })
    const res = await run({ groupId: 'group-A', filePath: './forms.json', fileContents: '[]', formsListMutation: true })
    expect(res.statusCode).toBe(409)
    expect(res.body.scope).toBe('group')
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  it('does NOT lock a non-structural forms.json write (no formsListMutation)', async () => {
    presence.primaryGroupEditor.mockReturnValue({ user: 'other', tabId: null })
    const res = await run({ groupId: 'group-A', filePath: './forms.json', fileContents: '[]' })
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
    expect(writeFormsList).toHaveBeenCalled()
  })

  // Owner 2026-11-25: one forms.json writer, no whitespace drift. Whatever spacing the editor sent,
  // the list is written by forms-list.js in its one format.
  it('a forms.json save goes through the single forms-list writer, whatever its spacing', async () => {
    const res = await run({ groupId: 'group-A', filePath: './forms.json', fileContents: '[{"id":"a"}]\n' })
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
    expect(writeFormsList).toHaveBeenCalledWith('/tangerine/groups/group-A/client/forms.json', [{ id: 'a' }])
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  it('a forms.json save that is not a JSON array is refused, nothing written', async () => {
    const res = await run({ groupId: 'group-A', filePath: './forms.json', fileContents: '{"id":"a"}' })
    expect(res.statusCode).toBe(400)
    expect(writeFormsList).not.toHaveBeenCalled()
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  it('refuses with 409 stale when the file changed since the client read it', async () => {
    fs.stat.mockResolvedValue({ mtimeMs: 5000 })
    const res = await run({ groupId: 'group-A', filePath: './form-abc/form.html', fileContents: 'x', baseVersion: 1000 })
    expect(res.statusCode).toBe(409)
    expect(res.body.status).toBe('stale')
    expect(res.body.currentVersion).toBe(5000)
    expect(fs.outputFile).not.toHaveBeenCalled()
  })

  it('saves when the client baseVersion is current', async () => {
    fs.stat.mockResolvedValue({ mtimeMs: 1000 })
    const res = await run({ groupId: 'group-A', filePath: './form-abc/form.html', fileContents: 'x', baseVersion: 1000 })
    expect(res.body).toEqual({ status: 'ok', version: 1000 })
    expect(fs.outputFile).toHaveBeenCalled()
  })

  it('creates a brand-new file (stat rejects) without a stale error', async () => {
    fs.stat.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })).mockResolvedValue({ mtimeMs: 2000 })
    const res = await run({ groupId: 'group-A', filePath: './form-new/form.html', fileContents: 'x', baseVersion: 1000 })
    expect(fs.outputFile).toHaveBeenCalled()
    expect(res.body).toEqual({ status: 'ok', version: 2000 })
  })
})
