/**
 * One npm run per distinct package.json; every directory with that package.json gets the same lock.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
jest.mock('/tangerine/server/src/groups-list.js', () => async () => [], { virtual: true })
const { alignLockfiles } = require('./align-lockfiles.js')

let root
const put = (rel, text) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const manifest = (dep, name = 'tangerine') => JSON.stringify({ name, dependencies: { [dep]: '^1.0.0' } })
const npm = (runs, fail = () => false) => async (command, { cwd }) => {
  const text = fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')
  runs.push({ cwd, hadLock: fs.existsSync(path.join(cwd, 'package-lock.json')) })
  if (fail(text)) { throw new Error('npm broke') }
  fs.writeFileSync(path.join(cwd, 'package-lock.json'), 'lock of ' + text)
}
const align = async (exec, groupNames) => {
  const lines = []
  await alignLockfiles({ contentSetsDir: path.join(root, 'sets'), groupsDir: path.join(root, 'groups'), groupNames, exec, log: l => lines.push(l) })
  return lines
}

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'align-spec-')); fs.mkdirSync(path.join(root, 'sets')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('runs npm once for equal package.json files and copies the lock to each of them', async () => {
  put('sets/default/package.json', manifest('a'))
  put('groups/g1/package.json', manifest('a'))
  put('groups/g2/package.json', manifest('a'))
  put('groups/g2/package-lock.json', 'stale')
  put('groups/g3/editor/package.json', manifest('b'))
  const runs = []
  const lines = await align(npm(runs), ['g1', 'g2', 'g3'])
  expect(runs).toHaveLength(2)
  for (const dir of ['sets/default', 'groups/g1', 'groups/g2']) { expect(read(dir + '/package-lock.json')).toBe('lock of ' + manifest('a')) }
  expect(read('groups/g3/editor/package-lock.json')).toBe('lock of ' + manifest('b'))
  expect(lines).toEqual(['ok   content-sets/default', 'ok   groups/g1', 'ok   groups/g2', 'ok   groups/g3/editor'])
})

it('makes the shared lock from the package.json alone, never from one group\'s old lock', async () => {
  put('groups/g1/package.json', manifest('a'))
  put('groups/g1/package-lock.json', 'stale')
  const runs = []
  await align(npm(runs), ['g1'])
  expect(runs[0].hadLock).toBe(false)
  expect(fs.existsSync(runs[0].cwd)).toBe(false)
})

it('runs in the directory itself when the package.json points at local files or has no name', async () => {
  const local = JSON.stringify({ name: 'x', dependencies: { a: 'file:../a' } })
  put('groups/g1/package.json', local)
  put('groups/g2/package.json', local)
  put('groups/g3/package.json', '{"dependencies":{}}')
  const runs = []
  await align(npm(runs), ['g1', 'g2', 'g3'])
  expect(runs.map(r => path.basename(r.cwd))).toEqual(['g1', 'g2', 'g3'])
})

it('reports a failure for each directory that shares the package.json, keeps their locks, and goes on', async () => {
  put('groups/g1/package.json', manifest('bad'))
  put('groups/g1/package-lock.json', 'old')
  put('groups/g2/package.json', manifest('bad'))
  put('groups/g3/package.json', manifest('a'))
  const runs = []
  const lines = await align(npm(runs, text => text.includes('bad')), ['g1', 'g2', 'g3'])
  expect(runs).toHaveLength(2)
  expect(lines).toEqual(['FAIL groups/g1: npm broke', 'FAIL groups/g2: npm broke', 'ok   groups/g3'])
  expect(read('groups/g1/package-lock.json')).toBe('old')
})

it('goes on when a package.json is not valid JSON', async () => {
  put('groups/g1/package.json', '{ nope')
  put('groups/g2/package.json', manifest('a'))
  const lines = await align(npm([]), ['g1', 'g2'])
  expect(lines[0]).toMatch(/^FAIL groups\/g1: /)
  expect(lines[1]).toBe('ok   groups/g2')
})
