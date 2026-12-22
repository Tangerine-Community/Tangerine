/**
 * `TangyModules.hookOne` runs one module's hook for one group; the enable rule is (T_MODULES union registry.modules) minus registry.disabled.
 * It must resolve a registry-only module, not only those built from `T_MODULES`, or the marker is written without the install.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const makeModulesDir = (modules) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tangy-modules-'))
  for (const [name, { manifest, index }] of Object.entries(modules)) {
    fs.mkdirSync(path.join(dir, name), { recursive: true })
    if (manifest) fs.writeFileSync(path.join(dir, name, 'manifest.json'), JSON.stringify(manifest))
    if (index) fs.writeFileSync(path.join(dir, name, 'index.js'), index)
  }
  return dir
}

/** A module whose `groupNew` records that it ran, in a file the spec can read back. */
const recordingModule = (receiptPath) => `
  module.exports = {
    name: 'recorder',
    hooks: {
      groupNew: async (data) => {
        require('fs').writeFileSync(${JSON.stringify(receiptPath)}, JSON.stringify(data))
        return { ...data, ran: true }
      }
    }
  }
`

describe('TangyModules.hookOne', () => {
  const originalModules = process.env.T_MODULES
  let dir
  let receipt

  beforeEach(() => {
    jest.resetModules()
    delete process.env.T_MODULES
    receipt = path.join(os.tmpdir(), `tangy-receipt-${Date.now()}-${Math.random()}.json`)
    dir = makeModulesDir({
      registryOnly: { manifest: { type: 'extension', runtime: 'hooks' }, index: recordingModule(receipt) },
      noManifest: { index: recordingModule(receipt) },
      hooklessModule: { manifest: { type: 'extension' }, index: 'module.exports = {}' }
    })
  })

  afterEach(() => {
    if (originalModules === undefined) delete process.env.T_MODULES
    else process.env.T_MODULES = originalModules
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(receipt, { force: true })
  })

  const build = () => require('./index.js')(dir)

  it('runs the hook of a module that is NOT in T_MODULES but has a manifest', async () => {
    // THE regression. Registry-only enablement is a first-class axis, not a fallback.
    const result = await build().hookOne('registryOnly', 'groupNew', { groupId: 'group-1' })
    expect(result.ran).toBe(true)
    expect(JSON.parse(fs.readFileSync(receipt, 'utf8')).groupId).toBe('group-1')
  })

  it('still runs the hook of a module that IS in T_MODULES', async () => {
    // The admit case for the other direction: the boot list must keep working unchanged.
    process.env.T_MODULES = "['registryOnly']"
    const result = await build().hookOne('registryOnly', 'groupNew', { groupId: 'group-2' })
    expect(result.ran).toBe(true)
  })

  it('REFUSES a module with no manifest -- enable-ability is the manifest, not the folder', async () => {
    // `readManifest` marks a manifest-less folder `legacy`, and the enable route already rejects those
    // with UNKNOWN_MODULE. Loading one here would route around that gate.
    const data = { groupId: 'group-3' }
    expect(await build().hookOne('noManifest', 'groupNew', data)).toBe(data)
    expect(fs.existsSync(receipt)).toBe(false)
  })

  it('is a no-op for an unknown module, a traversing name, and a module without that hook', async () => {
    const data = { groupId: 'group-4' }
    expect(await build().hookOne('nope', 'groupNew', data)).toBe(data)
    expect(await build().hookOne('hooklessModule', 'groupNew', data)).toBe(data)
    // Key hygiene at the point of use, not only at the caller: `moduleName` reaches a `require` path.
    expect(await build().hookOne('../../routes', 'groupNew', data)).toBe(data)
    expect(await build().hookOne('..', 'groupNew', data)).toBe(data)
    expect(await build().hookOne('a/b', 'groupNew', data)).toBe(data)
    expect(await build().hookOne('', 'groupNew', data)).toBe(data)
    expect(await build().hookOne(undefined, 'groupNew', data)).toBe(data)
  })

  it('does not load a module that throws on require -- it reports rather than crashing the request', async () => {
    fs.mkdirSync(path.join(dir, 'brokenModule'))
    fs.writeFileSync(path.join(dir, 'brokenModule', 'manifest.json'), '{}')
    fs.writeFileSync(path.join(dir, 'brokenModule', 'index.js'), 'throw new Error("boom")')
    await expect(build().hookOne('brokenModule', 'groupNew', { groupId: 'g' })).rejects.toThrow('boom')
  })
})

/**
 * `hookAvailable` broadcasts over every module installed on this host (routes mount once at boot, so registry-only modules need it).
 * Non-legacy only: a module without a manifest (e.g. `dat-output`, which shells out) must not be mounted on every host.
 */
describe('TangyModules.hookAvailable', () => {
  const originalModules = process.env.T_MODULES
  let dir
  let receipt

  beforeEach(() => {
    jest.resetModules()
    delete process.env.T_MODULES
    receipt = path.join(os.tmpdir(), `tangy-receipt-${Date.now()}-${Math.random()}.json`)
    dir = makeModulesDir({
      registryOnly: { manifest: { type: 'extension', runtime: 'hooks' }, index: recordingModule(receipt) },
      noManifest: { index: recordingModule(receipt) },
      hooklessModule: { manifest: { type: 'extension' }, index: 'module.exports = {}' }
    })
  })

  afterEach(() => {
    if (originalModules === undefined) delete process.env.T_MODULES
    else process.env.T_MODULES = originalModules
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(receipt, { force: true })
  })

  const build = () => require('./index.js')(dir)

  it('runs the hook of a module that has a manifest but is NOT in T_MODULES', async () => {
    await build().hookAvailable('groupNew', { groupId: 'group-1' })
    expect(JSON.parse(fs.readFileSync(receipt, 'utf8')).groupId).toBe('group-1')
  })

  it('REFUSES a manifest-less folder', async () => {
    // `noManifest` would write the same receipt, so an empty receipt proves it never ran.
    fs.rmSync(path.join(dir, 'registryOnly'), { recursive: true, force: true })
    await build().hookAvailable('groupNew', { groupId: 'group-2' })
    expect(fs.existsSync(receipt)).toBe(false)
  })

  it('runs a T_MODULES module EXACTLY ONCE -- the boot list and the disk scan must not double up', async () => {
    // A module mounting its routes twice is two copies of every middleware on every request.
    process.env.T_MODULES = "['registryOnly']"
    let calls = 0
    const modules = build()
    modules.modules[0].hooks.groupNew = async (data) => { calls += 1; return data }
    await modules.hookAvailable('groupNew', { groupId: 'group-3' })
    expect(calls).toBe(1)
  })

  it('does not let one module\'s failure stop the rest', async () => {
    fs.mkdirSync(path.join(dir, 'brokenModule'))
    fs.writeFileSync(path.join(dir, 'brokenModule', 'manifest.json'), '{}')
    fs.writeFileSync(path.join(dir, 'brokenModule', 'index.js'), 'throw new Error("boom")')
    // Route declaration runs at boot: one broken module must not take the whole server down with it.
    await build().hookAvailable('groupNew', { groupId: 'group-4' })
    expect(JSON.parse(fs.readFileSync(receipt, 'utf8')).groupId).toBe('group-4')
  })
})

