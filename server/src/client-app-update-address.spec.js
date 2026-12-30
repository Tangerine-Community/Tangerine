/**
 * AppInit (client/src/app/app-init.ts) on a tablet: when the app starts, the update plugin is pointed
 * at the group's server. Runs the real start code with a fake plugin, databases and asset files.
 */
const fs = require('fs')
const path = require('path')
const ts = require('typescript')

const APP = path.join(__dirname, '..', '..', 'client', 'src', 'app')
const GROUP = 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847'
const BUILT_IN = 'built into the APK'

/** Loads a client TypeScript file as CommonJS, taking its imports from `modules`. */
function load (file, modules = {}) {
  const source = fs.readFileSync(path.join(APP, file), 'utf8')
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true }
  const js = ts.transpileModule(source, { compilerOptions }).outputText
  const module = { exports: {} }
  new Function('module', 'exports', 'require', js)(module, module.exports, name => {
    if (!(name in modules)) throw new Error(`${file} imports ${name}, which this test does not provide`)
    return modules[name]
  })
  return module.exports
}

/**
 * Starts the app and waits until it is ready.
 * @param {object} appConfig the group's app-config.json
 * @param {string|null} channel text of the build channel file, null when it is missing
 * @param {object|undefined} plugin the update plugin, undefined when the app has none
 */
async function startApp (appConfig, channel, plugin) {
  const files = { './assets/app-config.json': JSON.stringify(appConfig), './assets/tangerine-build-channel': channel }
  let deviceReady
  global.window = { isCordovaApp: true, sqliteStorageFile: true, chcp: plugin }
  global.document = { addEventListener: (name, listener) => { if (name === 'deviceready') deviceReady = listener } }
  global.XMLHttpRequest = class {
    constructor () { this.listeners = {} }
    addEventListener (name, listener) { this.listeners[name] = listener }
    open (method, url) { this.url = url }
    send () {
      const text = files[this.url]
      this.status = typeof text === 'string' ? 200 : 404
      this.responseText = text || ''
      setImmediate(() => this.listeners.load.call(this))
    }
  }
  const emptyDb = () => ({ get: async () => { throw new Error('missing') } })
  const { AppInit } = load('app-init.ts', {
    '@angular/core': { Injectable: () => () => {} },
    './shared/_classes/app-config.class': { EncryptionPlugin: { SqlCipher: 'SqlCipher', CryptoPouch: 'CryptoPouch' } },
    './shared/_factories/db.factory': { connectToCryptoPouchDb: emptyDb, connectToPouchDb: emptyDb, connectToSqlCipherDb: emptyDb },
    './build-chcp-config-url': load('build-chcp-config-url.ts')
  })
  const started = new AppInit().Init()
  await deviceReady()
  await started
}

// Same rule as the plugin's ChcpXmlConfig.mergeOptionsFromJs: only the 'config-file' option sets the address.
const updatePlugin = () => ({
  url: BUILT_IN,
  configure (options, callback) {
    if (options['config-file']) this.url = options['config-file']
    callback(null)
  }
})

describe('the app update address when a tablet app starts', () => {
  const saved = {}
  beforeEach(() => {
    for (const name of ['window', 'document', 'XMLHttpRequest']) saved[name] = global[name]
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    for (const name of Object.keys(saved)) global[name] = saved[name]
    jest.restoreAllMocks()
  })

  it('follows the group server, on the channel the app was released to', async () => {
    const plugin = updatePlugin()
    await startApp({ serverUrl: 'https://new.example.org/', groupId: GROUP }, 'qa\n', plugin)
    expect(plugin.url).toBe(`https://new.example.org/releases/qa/apks/${GROUP}/www/chcp.json`)
  })

  it('uses prod when the channel file is missing', async () => {
    const plugin = updatePlugin()
    await startApp({ serverUrl: 'https://new.example.org/', groupId: GROUP }, null, plugin)
    expect(plugin.url).toBe(`https://new.example.org/releases/prod/apks/${GROUP}/www/chcp.json`)
  })

  it.each([
    ['the server address is not https', { serverUrl: 'http://new.example.org/', groupId: GROUP }],
    ['there is no server address', { groupId: GROUP }],
    ['there is no group', { serverUrl: 'https://new.example.org/' }]
  ])('keeps the address built into the APK when %s', async (_, appConfig) => {
    const plugin = updatePlugin()
    await startApp(appConfig, 'qa', plugin)
    expect(plugin.url).toBe(BUILT_IN)
  })

  it('starts without the update plugin, and when the plugin fails', async () => {
    const appConfig = { serverUrl: 'https://new.example.org/', groupId: GROUP }
    await expect(startApp(appConfig, 'qa', undefined)).resolves.toBeUndefined()
    await expect(startApp(appConfig, 'qa', { configure () { throw new Error('plugin') } })).resolves.toBeUndefined()
  })
})
