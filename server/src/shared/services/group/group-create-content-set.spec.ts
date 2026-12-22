/**
 * Audit run-1 #12 — `nest/group/create` passed the body's `contentSet` to `create-group`, which put it
 * inside a shell string (`cp -r "${contentSet}" ...`). A `"` or `$(...)` in it ran as a command. The
 * service now accepts only a content set the server lists in content-sets.json.
 */
const spawnMock: any = jest.fn(async (..._a: any[]) => ({ stdout: JSON.stringify({ _id: 'group-new' }) }))
jest.mock('promisify-child-process', () => ({ spawn: (...a: any[]) => spawnMock(...a) }))

import { GroupService } from './group.service'
const fs = require('fs-extra')

function service () {
  const s = Object.create(GroupService.prototype) as GroupService
  return s
}

beforeEach(() => {
  spawnMock.mockClear()
  jest.spyOn(fs, 'readJson').mockImplementation(async (p) => {
    if (String(p).endsWith('content-sets.json')) { return [{ id: 'default', label: 'Default' }, { id: 'Teach PCE', label: 'Teach' }] }
    throw new Error(`unexpected read ${p}`)
  })
})
afterEach(() => jest.restoreAllMocks())

describe('GroupService.create content set (#12)', () => {
  it.each([['default'], ['Teach PCE']])('creates from a listed content set %s', async (id) => {
    process.env.T_USER1 = 'user1'
    const group = await service().create('A', id, 'user1')
    expect(group._id).toBe('group-new')
    expect(spawnMock).toHaveBeenCalledWith('create-group', ['A', id], expect.anything())
  })

  it.each([
    ['x"; touch /tmp/pwn; echo "'],
    ['$(id)'],
    ['../../etc'],
    ['https://example.invalid/evil.git'],
  ])('refuses an unlisted content set %s without spawning', async (id) => {
    await expect(service().create('A', id, 'user1')).rejects.toMatchObject({ status: 400 })
    expect(spawnMock).not.toHaveBeenCalled()
  })
})

describe('create-group/bin.js never hands contentSet to a shell (#12)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../../scripts/create-group/bin.js'), 'utf8')
  it('no exec() template mentions contentSet', () => {
    const shellLines = src.split(/\r?\n/).filter(l => /\bexec\(/.test(l) && l.includes('contentSet'))
    expect(shellLines).toEqual([])
  })
  it('copies or clones the content set through execFile', () => {
    expect(src).toMatch(/execFile\('cp', \['-r', '--', contentSet, tmpGroupPath\]\)/)
    expect(src).toMatch(/execFile\('git', \['clone', '--', contentSet, tmpGroupPath\]/)
  })
})
