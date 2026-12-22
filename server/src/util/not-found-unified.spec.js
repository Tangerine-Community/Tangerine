/**
 * One test for "document does not exist": callers use `isNotFound` / `getOrNull` from
 * util/couch-docs.js. Excluded: roster files, integration `client/` and `container/`, the demo kit.
 */
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..')
const HAND_WRITTEN = /\b(?:e|err|error)\s*&&\s*\(?\s*(?:e|err|error)\.status\s*===\s*404|\be\.status\s*===\s*404/

const FILES = [
  'routes/device-credential-issue.js',
  'modules/integration/services/install.js',
  'modules/module-registry.js',
  'online-survey.js',
  'security/group-exists.js',
  'upgrade/run-pending-upgrades.js',
  'util/read-user-profiles.js'
]

describe.each(FILES)('%s', (file) => {
  const src = fs.readFileSync(path.join(SRC, file), 'utf8')
  it('uses the shared not-found test', () => {
    expect(src).toMatch(/require\('[^']*couch-docs\.js'\)/)
    expect(src).toMatch(/\b(isNotFound|getOrNull)\(/)
  })
  it('writes no "status === 404" of its own', () => {
    expect(src).not.toMatch(HAND_WRITTEN)
  })
})

// Behaviour on the two shapes the old checks disagreed on, through real callers.
describe('callers now agree on every shape of "missing"', () => {
  const { readRegistry } = require('../modules/module-registry.js')
  const failing = (err) => ({ get: async () => { throw err } })

  it.each([
    ['status 404', { status: 404 }],
    ['statusCode 404 (CouchDB over plain HTTP)', { statusCode: 404 }],
    ['name not_found', { name: 'not_found' }]
  ])('module registry: %s reads as an empty registry', async (_, err) => {
    expect(await readRegistry(failing(Object.assign(new Error('missing'), err)))).toEqual({ _id: 'module-registry', modules: [], disabled: [] })
  })

  it('module registry: any other failure is thrown, not read as empty', async () => {
    await expect(readRegistry(failing(Object.assign(new Error('boom'), { status: 500 })))).rejects.toMatchObject({ status: 500 })
  })
})
