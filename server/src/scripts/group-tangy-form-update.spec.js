/**
 * Sets tangy-form and tangy-form-editor in each group's package.json to the versions of this release.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
jest.mock('/tangerine/server/src/groups-list.js', () => async () => [], { virtual: true })
const { updateGroups, raise } = require('./group-tangy-form-update.js')
const { listUpgrades } = require('../upgrade/run-pending-upgrades.js')

const VERSIONS = { 'tangy-form': '^4.54.0', 'tangy-form-editor': '^7.26.0' }
let root
const put = (rel, text) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const manifest = (dependencies, more = {}) => JSON.stringify({ name: 'tangerine', dependencies, ...more }, null, 2) + '\n'
const npm = (runs = [], fail = () => false) => async (command, { cwd }) => {
  const text = fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')
  runs.push(cwd)
  if (fail(text)) { throw new Error('npm broke') }
  fs.writeFileSync(path.join(cwd, 'package-lock.json'), 'lock of ' + text)
}
const update = async (groupNames, exec = npm()) => {
  const lines = []
  const result = await updateGroups({ groupsDir: root, groupNames, versions: VERSIONS, exec, log: line => lines.push(line) })
  return { ...result, lines }
}

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'tangy-form-spec-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('raises both packages, changes nothing else, and writes the lock of the new file', async () => {
  const more = { scripts: { test: 'jest' }, devDependencies: { jest: '^29.7.0' } }
  put('g1/package.json', manifest({ rxjs: '~7.8.0', 'tangy-form': '^4.52.1', 'tangy-form-editor': '^7.20.0' }, more))
  const result = await update(['g1'])
  const expected = manifest({ rxjs: '~7.8.0', 'tangy-form': '^4.54.0', 'tangy-form-editor': '^7.26.0' }, more)
  expect(read('g1/package.json')).toBe(expected)
  expect(read('g1/package-lock.json')).toBe('lock of ' + expected)
  expect(result).toMatchObject({ updated: 1, failed: 0, lines: ['ok   g1'] })
})

it('does not add a package the group does not have', async () => {
  put('g1/package.json', manifest({ 'tangy-form': '^4.52.1' }))
  put('g2/package.json', manifest({ rxjs: '~7.8.0' }))
  const runs = []
  expect(await update(['g1', 'g2'], npm(runs))).toMatchObject({ updated: 1, failed: 0 })
  expect(read('g1/package.json')).toBe(manifest({ 'tangy-form': '^4.54.0' }))
  expect(read('g2/package.json')).toBe(manifest({ rxjs: '~7.8.0' }))
  expect(runs).toHaveLength(1)
})

it('leaves a current group alone, so a second run does nothing', async () => {
  put('g1/package.json', manifest({ 'tangy-form': '^4.52.1' }))
  await update(['g1'])
  const runs = []
  expect(await update(['g1'], npm(runs))).toMatchObject({ updated: 0, failed: 0, lines: [] })
  expect(runs).toHaveLength(0)
})

it.each([
  ['^4.52.1', '^4.54.0'], ['~4.9.0', '^4.54.0'], ['4.53.0', '^4.54.0'], ['^3.99.99', '^4.54.0'],
  ['^4.54.0', '^4.54.0'], ['^4.60.0', '^4.60.0'], ['^5.0.0', '^5.0.0'],
  ['latest', 'latest'], ['file:../tangy-form', 'file:../tangy-form'], ['github:x/tangy-form#fix', 'github:x/tangy-form#fix'],
  ['4.54.0-rc-1', '4.54.0-rc-1']
])('%s becomes %s', (from, to) => { expect(raise(from, '^4.54.0')).toBe(to) })

it('updates a package.json in a subfolder, never one in node_modules', async () => {
  put('g1/editor/package.json', manifest({ 'tangy-form': '^4.52.1' }))
  put('g1/node_modules/x/package.json', manifest({ 'tangy-form': '^4.0.0' }))
  await update(['g1'])
  expect(read('g1/editor/package.json')).toBe(manifest({ 'tangy-form': '^4.54.0' }))
  expect(read('g1/node_modules/x/package.json')).toBe(manifest({ 'tangy-form': '^4.0.0' }))
})

it('puts package.json back when the lock fails, so the next run tries again, and goes on', async () => {
  put('g1/package.json', manifest({ bad: '1.0.0', 'tangy-form': '^4.52.1' }))
  put('g1/package-lock.json', 'old')
  put('g2/package.json', '{ nope')
  put('g3/package.json', manifest({ 'tangy-form': '^4.52.1' }))
  const result = await update(['g1', 'g2', 'g3', 'no-folder'], npm([], text => text.includes('bad')))
  expect(result).toMatchObject({ updated: 1, failed: 2 })
  expect(result.lines[0]).toBe('FAIL g1: npm broke')
  expect(result.lines[1]).toMatch(/^FAIL g2: /)
  expect(read('g1/package.json')).toBe(manifest({ bad: '1.0.0', 'tangy-form': '^4.52.1' }))
  expect(read('g1/package-lock.json')).toBe('old')
})

it('runs at server start as its own upgrade, after v3.50.4.js', () => {
  const files = listUpgrades(fs.readdirSync(path.join(__dirname, '../upgrade')))
  expect(files.indexOf('v3.50.4-tangyform.js')).toBe(files.indexOf('v3.50.4.js') + 1)
})

it('takes the versions from the editor of this release', () => {
  const { dependencies } = require('../../../editor/package.json')
  expect(raise(dependencies['tangy-form'], '^0.0.1')).toMatch(/^\^\d+\.\d+\.\d+$/)
  expect(raise(dependencies['tangy-form-editor'], '^0.0.1')).toMatch(/^\^\d+\.\d+\.\d+$/)
})
