/**
 * `group-build.sh` refuses a build whose require/import names a loader (contains `!`), installs with
 * --ignore-scripts, and builds with an emptied environment (PATH and HOME only).
 * Run for real by bash against a temporary group folder with an npm stub; needs Git Bash on Windows.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const BASH = process.platform === 'win32' ? (fs.existsSync(GIT_BASH) ? GIT_BASH : null) : 'bash'
const describeIfBash = BASH ? describe : describe.skip

const posix = (p) => p.replace(/\\/g, '/')
let root
const at = (...parts) => path.join(root, ...parts)
const write = (rel, text, mode) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), text.replace(/\r/g, '')); if (mode) fs.chmodSync(at(rel), mode) }

function run () {
  const r = spawnSync(BASH, ['-c', 'PATH="$(cygpath -u "$STUBS" 2>/dev/null || echo "$STUBS"):$PATH" exec bash "$0" "$@"', path.join(__dirname, 'group-build.sh'), posix(at('group'))], {
    env: { ...process.env, STUBS: posix(at('stubs')), T_COUCHDB_ENDPOINT: 'http://admin:secret@couchdb:5984/', T_USER1_PASSWORD: 'not-a-real-password' },
    encoding: 'utf8',
    timeout: 60000
  })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}
const npmCalls = () => fs.existsSync(at('npm.log')) ? fs.readFileSync(at('npm.log'), 'utf8').trim().split('\n') : []

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'group-build-'))
  // The stubs log each call; webpack also records the environment the build received.
  write('stubs/npm', `#!/bin/bash\necho "$*" >> "${posix(at('npm.log'))}"\n`, 0o755)
  write('group/node_modules/.bin/webpack', `#!/bin/bash\necho "webpack $*" >> "${posix(at('npm.log'))}"\nenv > "${posix(at('build.env'))}"\n`, 0o755)
  // The group's own build script is never run: if it were, this would show in the log.
  write('group/package.json', '{"scripts":{"build":"echo GROUP-BUILD-SCRIPT-RAN"}}')
  // A custom app is the group whose app opens on `custom-app` (the same test the client makes).
  write('group/client/app-config.json', '{"homeUrl":"custom-app"}')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describeIfBash('group-build.sh', () => {
  it('builds a group whose requests name no loader, installing without lifecycle scripts', () => {
    write('group/client/index.js', "import './x.js'\nconst y = require('./y.js')\nalert('Done!')\n")
    const r = run()
    expect(r.code).toBe(0)
    expect(npmCalls()).toEqual(['run install-server -- --ignore-scripts', expect.stringMatching(/^webpack --config .*\/scripts\/webpack\.release\.js$/)])
  })

  it("builds with the server-owned webpack.release.js, never the group's own build script", () => {
    write('group/client/index.js', "import './x.js'\n")
    const r = run()
    expect(r.code).toBe(0)
    expect(npmCalls().join('\n')).not.toMatch(/run build/)
    expect(r.out).not.toMatch(/GROUP-BUILD-SCRIPT-RAN/)
  })

  it.each([
    ["require('!!./evil-loader.js!./x.js')"],
    ["import x from 'val-loader!./x.js'"],
    ["import 'style-loader!./x.css'"],
    ['import("-!./evil.js!./x.js")'],
    ["export * from '!=!./evil.js!./x.js'"],
    // Security review 2026-11-25: the scan must not depend on how the call is written.
    ["require(/* hidden */ '!!./evil.js!./x.js')"],
    ["require(\n  '!!./evil.js!./x.js'\n)"],
    ["const r = '!!./evil.js' + '!./x.js'; require(r)"],
    ["import(/* webpackChunkName: 'a' */ 'val-loader!./x.js')"],
    ["/* note */ require('!!./evil.js!./x.js')"]
  ])('refuses the build when a request names a loader: %s', (line) => {
    write('group/client/index.js', "import './ok.js'\n")
    write('group/client/sub/nested.js', line + '\n')
    const r = run()
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/inline webpack loader/i)
    expect(npmCalls()).toEqual([])
  })

  it('does not scan its own build output, client/custom-scripts.js', () => {
    write('group/client/index.js', "import './x.js'\n")
    write('group/client/custom-scripts.js', "require('!!./old-output.js!./x.js')\n")
    expect(run().code).toBe(0)
  })

  it.each([
    ['// Ordering matters: `!S.grades.length` throws on null'],
    ["    // was require('!!./old.js!./x.js')"]
  ])('builds when the only match is a // comment line: %s', (line) => {
    write('group/client/index.js', "import './x.js'\n" + line + '\n')
    expect(run().code).toBe(0)
  })

  it.each([
    [' * `!important` because `openAllItems()` writes an inline `display` on those same two buttons'],
    ['   * Keeps `!S.grades.length` out of the template'],
    ['/* `!important` because `openAllItems()` writes an inline `display` */'],
    ['  /** Keeps `!S.grades.length` out of the template']
  ])('builds when the only match is a block-comment line: %s', (line) => {
    write('group/client/index.js', "import './x.js'\n/**\n" + line + '\n */\n')
    expect(run().code).toBe(0)
  })

  it.each([
    ["const n = 2\n * require('!!./evil.js!./x.js')"],
    [" * import('val-loader!./x.js')"],
    ["/* ok */ const r = '!!./evil.js!./x.js'"]
  ])('refuses a request on a line that starts with *: %s', (line) => {
    write('group/client/index.js', "import './x.js'\n" + line + '\n')
    const r = run()
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/inline webpack loader/i)
  })

  it('scans a custom-scripts.js anywhere else', () => {
    write('group/client/index.js', "import './sub/custom-scripts.js'\n")
    write('group/client/sub/custom-scripts.js', "require('!!./evil.js!./x.js')\n")
    const r = run()
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/inline webpack loader/i)
  })

  it('refuses a node_modules folder inside client/ (editor-writable, so a bare loader name would resolve there)', () => {
    write('group/client/index.js', "import './x.js'\n")
    write('group/client/node_modules/evil/index.js', 'module.exports = function () {}\n')
    const r = run()
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/node_modules/)
    expect(npmCalls()).toEqual([])
  })

  it('runs the build without the server environment', () => {
    write('group/client/index.js', "import './x.js'\n")
    expect(run().code).toBe(0)
    const env = fs.readFileSync(at('build.env'), 'utf8')
    expect(env).not.toMatch(/T_COUCHDB_ENDPOINT|T_USER1_PASSWORD/)
    expect(env).toMatch(/^PATH=/m)
  })

  it('skips a group with no client/index.js', () => {
    const r = run()
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/skipping the group build/)
    expect(npmCalls()).toEqual([])
  })

  // Older core groups carry a client/index.js that is server-side CSV hooks (require('fs-extra'),
  // module.exports), not an app. Webpack cannot bundle it ("Can't resolve 'fs'"), and it was never
  // built for a release (rig group f2e27eca, 2026-11-26).
  it.each([
    ['an older core group (homeUrl dashboard, server-side index.js)', '{"homeUrl":"dashboard"}'],
    ['a group with no homeUrl', '{}']
  ])('skips %s', (label, appConfig) => {
    write('group/client/index.js', "const fs = require('fs-extra')\nmodule.exports = { name: 'class', hooks: {} }\n")
    write('group/client/app-config.json', appConfig)
    const r = run()
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/skipping the group build/)
    expect(npmCalls()).toEqual([])
  })
})

describe('the release scripts build only through group-build.sh', () => {
  it.each(['release-apk.sh', 'release-online-survey-app.sh'])('%s', (script) => {
    const src = fs.readFileSync(path.join(__dirname, script), 'utf8')
    expect(src).toMatch(/group-build\.sh/)
    expect(src).not.toMatch(/npm run (build|install-server)/)
  })
})
