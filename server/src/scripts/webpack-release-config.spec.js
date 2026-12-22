/**
 * The server-owned `webpack.release.js` refuses every request that names a loader, at resolve time (a source scan can be sidestepped).
 * Runs real webpack against a temporary group; each attack's loader writes a marker file that must never appear.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

let webpack = null
try { webpack = require(path.join(__dirname, '..', '..', '..', 'client', 'node_modules', 'webpack')) } catch (e) {}
const describeIfWebpack = webpack ? describe : describe.skip

const CONFIG = path.join(__dirname, 'webpack.release.js')

let group
const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(group, rel)), { recursive: true }); fs.writeFileSync(path.join(group, rel), text) }
const ranMarker = () => path.join(group, 'LOADER-RAN')
// An editor-written "loader": if webpack ever loads it, it leaves a marker.
const EVIL = `require('fs').writeFileSync(${JSON.stringify(path.join('MARKER_DIR', 'LOADER-RAN'))}.replace('MARKER_DIR', __dirname + '/..'), 'x'); module.exports = function (s) { return s }\n`

function build () {

  const cwd = process.cwd()
  process.chdir(group)
  let config
  try { jest.isolateModules(() => { config = require(CONFIG) }) } finally { process.chdir(cwd) }
  return new Promise((resolve) => {
    webpack(config, (err, stats) => {
      const errors = err ? [String(err)] : stats.toJson({ all: false, errors: true }).errors.map(e => e.message || String(e))
      resolve({ errors, output: path.join(group, 'client', 'custom-scripts.js') })
    })
  })
}

beforeEach(() => {
  group = fs.mkdtempSync(path.join(os.tmpdir(), 'webpack-release-'))
  write('client/x.js', 'module.exports = 1\n')
  write('client/evil.js', EVIL)
  write('client/evil loader.js', EVIL)
})
afterEach(() => fs.rmSync(group, { recursive: true, force: true }))

describeIfWebpack('webpack.release.js', () => {
  jest.setTimeout(60000)

  test('ADMIT: builds an ordinary group into client/custom-scripts.js', async () => {
    write('client/index.js', "const x = require('./x.js'); window.T = x; alert('Done!')\n")
    const r = await build()
    expect(r.errors).toEqual([])
    expect(fs.readFileSync(r.output, 'utf8')).toContain('window.T')
  })

  test.each([
    ['a plain inline loader', "require('!!./evil.js!./x.js')"],
    ['a path with a space', "require('!!./evil loader.js!./x.js')"],
    ['an escaped !', "require('\\x21\\x21./evil.js\\x21./x.js')"],
    ['a request assembled at runtime', "const n = 'x'; require('!!./evil.js!./' + n + '.js')"],
    ['an import()', "import('-!./evil.js!./x.js')"]
  ])('refuses %s and never runs the loader', async (label, line) => {
    write('client/index.js', line + '\n')
    const r = await build()
    expect(r.errors.join('\n')).toMatch(/inline webpack loader refused/)
    expect(fs.existsSync(ranMarker())).toBe(false)
  })

  test('refuses a request hidden in a file type a text scan would skip', async () => {
    write('client/index.js', "require('./payload.txt')\n")
    write('client/payload.txt', "require('!!./evil.js!./x.js')\n")
    const r = await build()
    expect(r.errors.join('\n')).toMatch(/inline webpack loader refused/)
    expect(fs.existsSync(ranMarker())).toBe(false)
  })

  const SECRET = 'release-secret-7f3a9c'
  const clientFilesHolding = (text) => fs.readdirSync(path.join(group, 'client'))
    .filter(f => fs.statSync(path.join(group, 'client', f)).isFile() && fs.readFileSync(path.join(group, 'client', f), 'utf8').includes(text))

  test.each([
    ['a new URL() asset', "const u = new URL('../.secret', import.meta.url); window.U = u\n"],
    ['a new Worker(new URL())', "new Worker(new URL('../.secret', import.meta.url))\n"],
    ['a plain require', "window.S = require('../secret.json')\n"],
    ['a file: URL import', null]
  ])('a file outside client/ and node_modules/ never lands in the release: %s', async (label, line) => {
    write('.secret', SECRET + '\n')
    write('secret.json', JSON.stringify({ k: SECRET }) + '\n')
    write('client/index.js', line || `import s from ${JSON.stringify('file://' + path.join(group, 'secret.json').replace(/\\/g, '/'))}; window.S = s\n`)
    await build()
    expect(clientFilesHolding(SECRET)).toEqual([])
  })

  test('ADMIT: a module from the group node_modules still bundles, and new URL stays a runtime value', async () => {
    write('node_modules/helper/index.js', 'module.exports = "from-helper"\n')
    write('client/index.js', "window.H = require('helper'); window.U = new URL('./x.png', location.href)\n")
    const r = await build()
    expect(r.errors).toEqual([])
    const out = fs.readFileSync(r.output, 'utf8')
    expect(out).toContain('from-helper')
    expect(out).toContain('./x.png')
  })

  test.each([
    ['import.meta.url', "window.U = import.meta.url\n"],
    ['a bare import.meta', "window.M = import.meta\n"],
    ['destructuring', "const { url } = import.meta; window.U = url\n"],
    ['typeof', "window.T = typeof import.meta\n"],
    ['a computed member', "window.U = import.meta['url']\n"],
    ['import.meta.dirname', "window.D = import.meta.dirname\n"],
    ['a nested function in a required file', "window.F = require('./meta.js')\n"]
  ])('refuses %s, so the build path never reaches the release', async (label, line) => {
    write('client/meta.js', 'module.exports = function () { return import.meta.filename }\n')
    write('client/index.js', line)
    const r = await build()
    expect(r.errors.join('\n')).toMatch(/import\.meta refused/)
    const out = fs.existsSync(r.output) ? fs.readFileSync(r.output, 'utf8') : ''
    expect(out).not.toContain(group.replace(/\\/g, '/'))
  })

  test('ADMIT: the words import.meta in a string or comment still build', async () => {
    write('client/index.js', "// import.meta.url\nwindow.S = 'import.meta.url'\n")
    const r = await build()
    expect(r.errors).toEqual([])
    expect(fs.readFileSync(r.output, 'utf8')).toContain("'import.meta.url'")
  })

  test.each([
    ['an .mjs module', () => {
      write('client/meta.mjs', 'export default import.meta.url\n')
      write('client/index.js', "import u from './meta.mjs'; window.U = u\n")
    }],
    ['a .js module under "type": "module"', () => {
      write('client/package.json', JSON.stringify({ type: 'module' }) + '\n')
      write('client/meta.js', 'export default import.meta.url\n')
      write('client/index.js', "import u from './meta.js'; window.U = u\n")
    }]
  ])('refuses import.meta in %s (the strict ES module parser)', async (label, setup) => {
    setup()
    const r = await build()
    expect(r.errors.join('\n')).toMatch(/import\.meta refused/)
    const out = fs.existsSync(r.output) ? fs.readFileSync(r.output, 'utf8') : ''
    expect(out).not.toContain(group.replace(/\\/g, '/'))
  })

  test('ADMIT: an .mjs module without import.meta still builds', async () => {
    write('client/plain.mjs', "export default 'from-mjs'\n")
    write('client/index.js', "import p from './plain.mjs'; window.P = p\n")
    const r = await build()
    expect(r.errors).toEqual([])
    expect(fs.readFileSync(r.output, 'utf8')).toContain('from-mjs')
  })

  test('a bare loader name in an editor-written node_modules is refused too', async () => {
    write('client/node_modules/evil-loader/index.js', EVIL.replace("__dirname + '/..'", "__dirname + '/../../..'"))
    write('client/index.js', "require('evil-loader!./x.js')\n")
    const r = await build()
    expect(r.errors.join('\n')).toMatch(/inline webpack loader refused/)
    expect(fs.existsSync(ranMarker())).toBe(false)
  })
})
