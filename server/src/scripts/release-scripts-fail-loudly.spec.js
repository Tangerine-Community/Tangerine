/**
 * A release script whose build fails must exit non-zero; PWA and APK keep the previous release (swap in only when complete),
 * a failed online-survey release leaves none, and release-apk.sh never writes "APK ready" for a failed build.
 * Scripts run for real under bash (Git Bash on Windows, never WSL) against a temp TANGERINE_ROOT with heavy tools stubbed on PATH.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn, spawnSync } = require('child_process')

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const BASH = process.platform === 'win32' ? (fs.existsSync(GIT_BASH) ? GIT_BASH : null) : 'bash'
const describeIfBash = BASH ? describe : describe.skip

const posix = (p) => p.replace(/\\/g, '/')
let root
const at = (...parts) => path.join(root, ...parts)
const write = (rel, text, mode) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), text.replace(/\r/g, '')); if (mode) fs.chmodSync(at(rel), mode) }
const stub = (name, body) => write(`stubs/${name}`, `#!/bin/bash\n${body}\n`, 0o755)

function run (script, args, env = {}) {
  const r = spawnSync(BASH, ['-c', 'PATH="$(cygpath -u "$STUBS" 2>/dev/null || echo "$STUBS"):$PATH" exec bash "$0" "$@"', path.join(__dirname, script), ...args], {
    env: { ...process.env, STUBS: posix(at('stubs')), TANGERINE_ROOT: posix(root), T_ARCHIVE_PWAS_TO_DISK: 'false', T_ARCHIVE_APKS_TO_DISK: 'false', T_ORIENTATION: 'any', ...env },
    encoding: 'utf8',
    timeout: 60000
  })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

// A group with a package.json gets `npm run install-server` and a webpack build (a group without client/index.js must not fail the release).
// The build runs under `env -i`, so the stub cannot read the test's environment: its log path is baked in and failure is a marker file.
function groupBuild (group, { fail = false } = {}) {
  write(`groups/${group}/package.json`, '{"scripts":{"install-server":"x","build":"x"}}')
  write(`groups/${group}/client/app-config.json`, '{"homeUrl":"custom-app"}')
  if (fail) write('npm-build-fail', '')
  stub('npm', `echo "npm $*" >> "${posix(at('npm.log'))}"`)
  // The build is the group's webpack run with the server-owned webpack.release.js, not `npm run build`.
  write(`groups/${group}/node_modules/.bin/webpack`, [
    '#!/bin/bash',
    `echo "webpack $*" >> "${posix(at('npm.log'))}"`,
    'test -f client/index.js || { echo "[webpack-cli] Unknown command or entry ./client/index.js"; exit 2; }',
    `test -f "${posix(at('npm-build-fail'))}" && { echo "webpack: compile error"; exit 1; }`,
    'echo built > client/custom-scripts.js'
  ].join('\n') + '\n', 0o755)
}
const npmRan = () => fs.existsSync(at('npm.log')) ? fs.readFileSync(at('npm.log'), 'utf8') : ''

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describeIfBash('release-pwa.sh', () => {
  const RELEASE = 'client/releases/qa/pwas/group-x'
  beforeEach(() => {
    write('client/builds/pwa/manifest.json', '{"orientation":"T_ORIENTATION"}')
    write('client/builds/pwa/logo.svg', '<svg/>')
    write('client/builds/pwa/release-uuid/app/assets/placeholder', 'x')
    write('content/forms.json', '[]')
    write(`${RELEASE}/old-uuid.js`, 'previous release')
    stub('workbox', 'test "$WORKBOX_FAIL" = 1 && { echo "workbox exploded"; exit 1; }\necho "self.x=1" > .pwa-temporary/sw.js')
    // The script calls ./node_modules/.bin/workbox; point it at the stub.
    write('client/pwa-tools/service-worker-generator/node_modules/.bin/workbox', '#!/bin/bash\nexec workbox "$@"\n', 0o755)
    write('client/pwa-tools/service-worker-generator/workbox-cli-config.js', 'module.exports = {}')
    write('client/pwa-tools/service-worker-generator/remove-old-cache.js', '// removes the old cache\n')
  })
  const release = (env, content = posix(at('content'))) => run('release-pwa.sh', ['group-x', content, 'qa', 'new-uuid', 'v1'], env)

  it('replaces the previous release when every step succeeds (admit case)', () => {
    const r = release()
    expect(r.out).not.toMatch(/No such file|cannot|error/i)
    expect(r.code).toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'new-uuid.js'), 'utf8')).toBe('self.x=1\n// removes the old cache\n')
    expect(fs.readFileSync(at(RELEASE, 'release-uuid.txt'), 'utf8').trim()).toBe('new-uuid')
    expect(fs.existsSync(at(RELEASE, 'new-uuid', 'app', 'assets', 'forms.json'))).toBe(true)
    expect(fs.existsSync(at(RELEASE, 'old-uuid.js'))).toBe(false)
    expect(fs.existsSync(at(`${RELEASE}.previous`))).toBe(false)
  })

  it('the REAL build template has no app/assets folder: the release still succeeds (rig, 2026-11-17)', () => {
    // dist/tangerine-client has no assets/ (release-pwa creates it from the content). The old
    // rm -r printed a harmless "No such file"; under set -e it stopped every real release.
    fs.rmSync(at('client/builds/pwa/release-uuid/app/assets'), { recursive: true })
    write('client/builds/pwa/release-uuid/app/index.html', '<html></html>')
    const r = release()
    expect(r.code).toBe(0)
    expect(fs.existsSync(at(RELEASE, 'new-uuid', 'app', 'assets', 'forms.json'))).toBe(true)
  })

  it('a first release for a group (no previous directory) succeeds', () => {
    fs.rmSync(at(RELEASE), { recursive: true })
    const r = release()
    expect(r.code).toBe(0)
    expect(fs.existsSync(at(RELEASE, 'new-uuid.js'))).toBe(true)
  })

  it('exits non-zero and keeps the previous release when workbox fails', () => {
    const r = release({ WORKBOX_FAIL: '1' })
    expect(r.code).not.toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'old-uuid.js'), 'utf8')).toBe('previous release')
  })

  it('exits non-zero and keeps the previous release when the content path is missing', () => {
    const r = release({}, posix(at('no-such-content')))
    expect(r.code).not.toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'old-uuid.js'), 'utf8')).toBe('previous release')
  })

  it('a failed run leaves nothing behind that breaks the next release', () => {
    release({ WORKBOX_FAIL: '1' })
    const r = release()
    expect(r.code).toBe(0)
    expect(fs.existsSync(at(RELEASE, 'pwa'))).toBe(false)
    expect(fs.existsSync(at(RELEASE, 'new-uuid.js'))).toBe(true)
  })

  // Every release used one shared .pwa-temporary folder, so a second release started while the first
  // was building deleted or overwrote the first one's files: on the rig (2026-10-29) one group got
  // the other's release-uuid.txt and the other a stray pwa/ folder.
  const PWA_LOCK = 'client/pwa-tools/service-worker-generator/.pwa-work-group-x.lock'
  const PWA_WORK = 'client/pwa-tools/service-worker-generator/.pwa-work-group-x'

  it('refuses a second release of the same group while one is building, and leaves it alone', () => {
    write(PWA_LOCK, '')
    write(`${PWA_WORK}/.pwa-temporary/in-flight`, 'another release')
    const r = release()
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/already in progress/)
    expect(fs.existsSync(at(PWA_LOCK))).toBe(true)
    expect(fs.readFileSync(at(`${PWA_WORK}/.pwa-temporary/in-flight`), 'utf8')).toBe('another release')
    expect(fs.readFileSync(at(RELEASE, 'old-uuid.js'), 'utf8')).toBe('previous release')
  })

  it('a stale lock (older than 20 minutes) does not block the release (admit case)', () => {
    write(PWA_LOCK, '')
    const old = new Date(Date.now() - 21 * 60 * 1000)
    fs.utimesSync(at(PWA_LOCK), old, old)
    const r = release()
    expect(r.code).toBe(0)
    expect(fs.existsSync(at(RELEASE, 'new-uuid.js'))).toBe(true)
    expect(fs.existsSync(at(PWA_LOCK))).toBe(false)
    expect(fs.existsSync(at(PWA_WORK))).toBe(false)
  })

  it('another group\'s release in progress does not block this one (admit case)', () => {
    write('client/pwa-tools/service-worker-generator/.pwa-work-group-y.lock', '')
    const r = release()
    expect(r.code).toBe(0)
    expect(fs.existsSync(at(RELEASE, 'new-uuid.js'))).toBe(true)
  })

  it('the lock is released when a release fails', () => {
    release({ WORKBOX_FAIL: '1' })
    expect(fs.existsSync(at(PWA_LOCK))).toBe(false)
  })

  it('two groups released at the same time each get their own release (admit case)', async () => {
    // workbox runs while both releases are building, so their work folders overlap in time.
    stub('workbox', 'sleep 1\necho "self.x=1" > .pwa-temporary/sw.js')
    write('content-y/forms.json', '[{"id":"y"}]')
    const start = (group, content, uuid) => new Promise(resolve => {
      const p = spawn(BASH, ['-c', 'PATH="$(cygpath -u "$STUBS" 2>/dev/null || echo "$STUBS"):$PATH" exec bash "$0" "$@"', path.join(__dirname, 'release-pwa.sh'), group, content, 'qa', uuid, 'v1'], {
        env: { ...process.env, STUBS: posix(at('stubs')), TANGERINE_ROOT: posix(root), T_ARCHIVE_PWAS_TO_DISK: 'false', T_ORIENTATION: 'any' }
      })
      p.on('close', resolve)
    })
    const codes = await Promise.all([
      start('group-x', posix(at('content')), 'uuid-x'),
      start('group-y', posix(at('content-y')), 'uuid-y')
    ])
    expect(codes).toEqual([0, 0])
    const y = 'client/releases/qa/pwas/group-y'
    expect(fs.readFileSync(at(RELEASE, 'release-uuid.txt'), 'utf8').trim()).toBe('uuid-x')
    expect(fs.readFileSync(at(y, 'release-uuid.txt'), 'utf8').trim()).toBe('uuid-y')
    expect(fs.existsSync(at(RELEASE, 'uuid-x.js'))).toBe(true)
    expect(fs.existsSync(at(y, 'uuid-y.js'))).toBe(true)
    expect(fs.readFileSync(at(y, 'uuid-y', 'app', 'assets', 'forms.json'), 'utf8')).toBe('[{"id":"y"}]')
    expect(fs.existsSync(at(RELEASE, 'pwa'))).toBe(false)
    expect(fs.existsSync(at(y, 'pwa'))).toBe(false)
  }, 30000)

  // A custom app (a group with client/index.js) got its custom-scripts.js rebuilt only by an APK or
  // survey release, so a PWA shipped whatever the last of those left behind (owner 2026-11-26).
  const GROUP_CLIENT = 'groups/group-x/client'
  const releaseGroup = (env) => release(env, posix(at(GROUP_CLIENT)))

  it('a custom app (client/index.js) is built and the PWA ships what this release built (admit case)', () => {
    groupBuild('group-x')
    write(`${GROUP_CLIENT}/forms.json`, '[]')
    write(`${GROUP_CLIENT}/index.js`, '')
    write(`${GROUP_CLIENT}/custom-scripts.js`, 'previous build')
    const r = releaseGroup()
    expect(r.code).toBe(0)
    expect(npmRan()).toContain('webpack --config')
    expect(fs.readFileSync(at(RELEASE, 'new-uuid', 'app', 'assets', 'custom-scripts.js'), 'utf8').trim()).toBe('built')
  })

  it('a core group (no client/index.js) is not built and ships the custom-scripts.js it has', () => {
    groupBuild('group-x')
    write(`${GROUP_CLIENT}/forms.json`, '[]')
    write(`${GROUP_CLIENT}/custom-scripts.js`, 'hand-written')
    const r = releaseGroup()
    expect(r.code).toBe(0)
    expect(npmRan()).not.toContain('webpack --config')
    expect(fs.readFileSync(at(RELEASE, 'new-uuid', 'app', 'assets', 'custom-scripts.js'), 'utf8')).toBe('hand-written')
  })

  // Rig group f2e27eca (2026-11-26): an older core group with a package.json and a server-side
  // client/index.js (CSV hooks). It must release exactly as before 3cc58153e: no build, its own
  // custom-scripts.js shipped.
  it('an older core group (server-side client/index.js, homeUrl dashboard) is not built and releases (admit case)', () => {
    groupBuild('group-x')
    write(`${GROUP_CLIENT}/forms.json`, '[]')
    write(`${GROUP_CLIENT}/app-config.json`, '{"homeUrl":"dashboard"}')
    write(`${GROUP_CLIENT}/index.js`, "const fs = require('fs-extra')\nmodule.exports = { hooks: {} }\n")
    write(`${GROUP_CLIENT}/custom-scripts.js`, 'as it was')
    const r = releaseGroup()
    expect(r.code).toBe(0)
    expect(npmRan()).not.toContain('webpack --config')
    expect(fs.readFileSync(at(RELEASE, 'new-uuid', 'app', 'assets', 'custom-scripts.js'), 'utf8')).toBe('as it was')
  })

  it('a custom app that fails to build gets no release and keeps the previous one', () => {
    groupBuild('group-x', { fail: true })
    write(`${GROUP_CLIENT}/forms.json`, '[]')
    write(`${GROUP_CLIENT}/index.js`, '')
    const r = releaseGroup()
    expect(r.code).not.toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'old-uuid.js'), 'utf8')).toBe('previous release')
    expect(fs.existsSync(at(RELEASE, 'new-uuid'))).toBe(false)
  })
})

describeIfBash('release-online-survey-app.sh', () => {
  const RELEASE = 'client/releases/qa/online-survey-apps/group-x/form-1'
  beforeEach(() => {
    write('online-survey-app/dist/online-survey-app/index.html', '<html>new</html>')
    write('online-survey-app/dist/online-survey-app/assets/app-config.json', '{}')
    write('groups/group-x/client/form-1/form.html', '<tangy-form></tangy-form>')
    write('groups/group-x/client/app-config.json', '{}')
    write('translations/translation.fr.json', '{}')
    write(`${RELEASE}/index.html`, 'previous release')
    // jq: the script only needs the program's input file back on stdout. jq runs when the build is
    // complete but app-config (requireAccessCode) is not yet written: LIVE_CHECK makes it fail if anything of the
    // half-built release is already under the public releases folder.
    stub('jq', 'test "$JQ_FAIL" = 1 && exit 5\ntest -n "$LIVE_CHECK" && test -n "$(ls -A "$(dirname "$LIVE_CHECK")")" && exit 7\nfor a in "$@"; do last="$a"; done\ncat "$last"')
  })
  const release = (env) => run('release-online-survey-app.sh', ['group-x', 'form-1', 'qa', 'App', 'key1'], env)
  // Owner ruling 2026-11-17: a failed survey release is no release and no link. The user is told it
  // failed and releases again; the previous release is not kept or restored. Nothing half-built may
  // stay in the publicly served releases folder.
  const GROUP_DIR = 'client/releases/qa/online-survey-apps/group-x'
  const expectNoRelease = () => {
    expect(fs.readdirSync(at(GROUP_DIR))).toEqual([])
    const staging = at('client/releases/.staging/qa/online-survey-apps/group-x')
    expect(fs.existsSync(staging) ? fs.readdirSync(staging) : []).toEqual([])
  }

  it('never serves the half-built release from the public path while it is being built', () => {
    const r = release({ LIVE_CHECK: posix(at(RELEASE)) })
    expect(r.code).toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'index.html'), 'utf8')).toBe('<html>new</html>')
    expect(fs.readdirSync(at(GROUP_DIR))).toEqual(['form-1'])
  })

  it('replaces the previous release when every step succeeds (admit case)', () => {
    const r = release()
    expect(r.code).toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'index.html'), 'utf8')).toBe('<html>new</html>')
    expect(fs.existsSync(at(RELEASE, 'assets', 'form', 'form.html'))).toBe(true)
    expect(fs.existsSync(at(`${RELEASE}.building`))).toBe(false)
  })

  it('exits non-zero and leaves no release when the app dist is missing', () => {
    fs.rmSync(at('online-survey-app'), { recursive: true })
    const r = release()
    expect(r.code).not.toBe(0)
    expectNoRelease()
  })

  it('exits non-zero and leaves no release when the form has no html', () => {
    fs.rmSync(at('groups/group-x/client/form-1'), { recursive: true })
    const r = release()
    expect(r.code).not.toBe(0)
    expectNoRelease()
  })

  it('exits non-zero and leaves no release when writing app-config fails', () => {
    const r = release({ JQ_FAIL: '1' })
    expect(r.code).not.toBe(0)
    expectNoRelease()
  })
  it('a group with a package.json but no client/index.js still releases, without running the build', () => {
    groupBuild('group-x')
    const r = release()
    expect(r.code).toBe(0)
    expect(npmRan()).not.toContain('webpack --config')
    expect(fs.readFileSync(at(RELEASE, 'index.html'), 'utf8')).toBe('<html>new</html>')
  })

  it('a group with client/index.js runs its build and releases (admit case)', () => {
    groupBuild('group-x')
    write('groups/group-x/client/index.js', '')
    const r = release()
    expect(r.code).toBe(0)
    expect(npmRan()).toContain('webpack --config')
    expect(fs.readFileSync(at(RELEASE, 'index.html'), 'utf8')).toBe('<html>new</html>')
  })

  it('ships the custom-scripts.js this release built, not the one left by the previous build', () => {
    groupBuild('group-x')
    write('groups/group-x/client/index.js', '')
    write('groups/group-x/client/custom-scripts.js', 'previous build')
    expect(release().code).toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'assets', 'custom-scripts.js'), 'utf8').trim()).toBe('built')
  })

  it('a group without client/index.js ships the custom-scripts.js it already has', () => {
    groupBuild('group-x')
    write('groups/group-x/client/custom-scripts.js', 'hand-written')
    expect(release().code).toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'assets', 'custom-scripts.js'), 'utf8')).toBe('hand-written')
  })

  it('exits non-zero and leaves no release when a group with client/index.js fails to build', () => {
    groupBuild('group-x', { fail: true })
    write('groups/group-x/client/index.js', '')
    const r = release()
    expect(r.code).not.toBe(0)
    expectNoRelease()
  })
})

describeIfBash('release-apk.sh', () => {
  const RELEASE = 'client/releases/qa/apks/group-x'
  const STATUS = 'client/releases/qa/apks/group-x.json'
  beforeEach(() => {
    write('client/builds/apk/config.xml', '<widget id="org.rti.tangerine"><name>Tangerine</name><content src="CHCP_URL"/></widget>')
    write('client/builds/apk/www/shell/assets/placeholder', 'x')
    write('client/android-tools/cordova-hot-code-push/cordova-hcp-template.json', '{"update":"URL","name":"APPNAME","id":"PACKAGE"}')
    write('server/src/scripts/cordova-hcp-build.js', '')
    write('server/src/scripts/dedupe-android-manifest.js', '')
    write('logo.svg', '<svg/>')
    write('content/forms.json', '[]')
    write(`${RELEASE}/group-x.apk`, 'previous apk')
    write(`${RELEASE}/www/chcp.json`, 'previous chcp')
    stub('rsync', 'n=$#; src="${@:n-1:1}"; dst="${@:n:1}"; mkdir -p "$dst" && cp -r "$src". "$dst"')
    stub('cordova', [
      'case "$1 $2" in',
      '  "compile android") test "$CORDOVA_FAIL" = compile && exit 1',
      '    mkdir -p platforms/android/app/build/outputs/apk/debug && echo new-apk > platforms/android/app/build/outputs/apk/debug/app-debug.apk ;;',
      '  "platform add") test "$CORDOVA_FAIL" = add && exit 1 ;;',
      'esac',
      'exit 0'
    ].join('\n'))
  })
  const release = (env) => run('release-apk.sh', ['group-x', posix(at('content')), 'qa', 'https', 'example.test', 'org.example', 'App', 'b1', 'v1'], env)
  const status = () => JSON.parse(fs.readFileSync(at(STATUS), 'utf8'))

  it('publishes the APK and says it is ready (admit case)', () => {
    const r = release()
    expect(r.code).toBe(0)
    expect(fs.readFileSync(at(RELEASE, 'group-x.apk'), 'utf8').trim()).toBe('new-apk')
    expect(status()).toEqual({ processing: false, step: 'APK ready', filepath: 'group-x/group-x.apk' })
    expect(fs.existsSync(at(`${RELEASE}.building`))).toBe(false)
  })

  it.each(['compile', 'add'])('when cordova %s fails: non-zero exit, no "APK ready", previous release kept', (step) => {
    const r = release({ CORDOVA_FAIL: step })
    expect(r.code).not.toBe(0)
    expect(status().step).not.toBe('APK ready')
    expect(status().failed).toBe(true)
    expect(fs.readFileSync(at(RELEASE, 'group-x.apk'), 'utf8')).toBe('previous apk')
    expect(fs.readFileSync(at(RELEASE, 'www', 'chcp.json'), 'utf8')).toBe('previous chcp')
  })
  it('a group with a package.json but no client/index.js still publishes the APK, without running the build', () => {
    groupBuild('group-x')
    const r = release()
    expect(r.code).toBe(0)
    expect(npmRan()).not.toContain('webpack --config')
    expect(status().step).toBe('APK ready')
  })

  it('a group with client/index.js runs its build before the APK (admit case)', () => {
    groupBuild('group-x')
    write('groups/group-x/client/index.js', '')
    const r = release()
    expect(r.code).toBe(0)
    expect(npmRan()).toContain('webpack --config')
    expect(status().step).toBe('APK ready')
  })

  it('an older core group (server-side client/index.js, homeUrl dashboard) publishes the APK without a build (admit case)', () => {
    groupBuild('group-x')
    write('groups/group-x/client/app-config.json', '{"homeUrl":"dashboard"}')
    write('groups/group-x/client/index.js', "const fs = require('fs-extra')\nmodule.exports = { hooks: {} }\n")
    const r = release()
    expect(r.code).toBe(0)
    expect(npmRan()).not.toContain('webpack --config')
    expect(status().step).toBe('APK ready')
  })

  it('when a group with client/index.js fails to build: non-zero exit, no "APK ready", previous release kept', () => {
    groupBuild('group-x', { fail: true })
    write('groups/group-x/client/index.js', '')
    const r = release()
    expect(r.code).not.toBe(0)
    expect(status().step).not.toBe('APK ready')
    expect(fs.readFileSync(at(RELEASE, 'group-x.apk'), 'utf8')).toBe('previous apk')
  })
})
