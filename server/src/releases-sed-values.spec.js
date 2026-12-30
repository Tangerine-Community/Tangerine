/**
 * Release scripts splice values into `sed "s#PLACEHOLDER#<value>#g"`; a `#` in a value lets sed's `e` flag run the rest as a command.
 * The route must refuse app name, APK package/app name and release type outside a strict shape before a script runs.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const calls = []
jest.mock('child_process', () => ({
  exec: (cmd, cb) => { if (cb) { cb(null, { stdout: '', stderr: '' }) } },
  execFile: (file, args, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {} }
    calls.push({ file, args })
    if (cb) { cb(null, { stdout: '', stderr: '' }) }
  }
}))

let appConfig = {}
jest.mock('fs-extra', () => ({
  readFile: async () => JSON.stringify(appConfig),
  remove: async () => {},
  appendFile: async () => {}
}))
jest.mock('./db.js', () => jest.fn().mockImplementation(() => ({
  async get (id) { return { _id: id } },
  async put () { return { ok: true } },
  async allDocs () { return { rows: [] } }
})))

const { releaseAPK, releaseOnlineSurveyApp } = require('./releases.js')

const GROUP = 'group-a'
const KEY = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const SED_BREAKOUT = 'x#e touch /tmp/pwned #'

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (c) => { res.statusCode = c; return res }
  res.send = (b) => { res.body = b; return res }
  return res
}
const survey = async (params) => {
  const res = mkRes()
  await releaseOnlineSurveyApp({
    params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod', appName: 'Survey', uploadKey: KEY, ...params }, body: {}
  }, res)
  return res
}
const apk = async (body = {}) => {
  const res = mkRes()
  await releaseAPK({ params: { group: GROUP }, body: { releaseType: 'prod', versionTag: '1.0', buildId: 'b1', ...body } }, res, () => {})
  return res
}
const ran = (name) => calls.filter(c => String(c.file).includes(name))

beforeEach(() => { calls.length = 0; appConfig = {}; process.env.T_PROTOCOL = 'https'; process.env.T_HOST_NAME = 'example.org' })

describe('online survey release values reaching sed (#13)', () => {
  // Titles are free text; a real one has a slash (see online-survey-release-routing.spec.js).
  it.each([['Survey'], ['Baseline Survey 2026'], ['Évaluation_élèves-v1.2'], ['Internal/External Behaviors'], ["Teacher's check (term 1)"], ['Form # 2'], [SED_BREAKOUT]])('releases app name %s', async (appName) => {
    const res = await survey({ appName })
    expect(res.body.statusCode).toBe(200)
    expect(ran('release-online-survey-app')).toHaveLength(1)
    expect(ran('release-online-survey-app')[0].args[3]).toBe(appName)
  })
  it.each([['a\\b'], ['Tom & Jerry'], ['say "hi"'], ['<name>'], ['line\nbreak'], ['']])('refuses app name %j before any script runs', async (appName) => {
    const res = await survey({ appName })
    expect(res.body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
  it('refuses a release type that could close the substitution', async () => {
    const res = await survey({ releaseType: 'prod#e id#' })
    expect(res.body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
  // Audit run-3 #29: sanitize-filename keeps `$ ( ) # ;` and spaces, and the form id lands in sed
  // program text and in rm/cp operands. Rig-confirmed: `f$(touch${IFS}MARK29)#e` ran the command.
  it.each([['f$(touch${IFS}MARK29)#e'], ['a b'], ['x;id'], ['f#e'], ['..'], ['.hidden'], ['']])('refuses form id %j before any script runs', async (formId) => {
    const res = await survey({ formId })
    expect(res.body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
  it.each([['form-1'], ['registration-role-1'], ['user_profile_v2'], ['d575114d-e262-4459-9568-feaad33ebb3e']])('releases form id %s', async (formId) => {
    const res = await survey({ formId })
    expect(res.body.statusCode).toBe(200)
    expect(ran('release-online-survey-app')[0].args[1]).toBe(formId)
  })
})

describe('APK release values reaching sed (#13)', () => {
  it('releases with the default package and app name', async () => {
    const res = await apk()
    expect(res.body.statusCode).toBe(200)
    expect(ran('release-apk')).toHaveLength(1)
  })
  it('releases a configured reverse-domain package and spaced app name', async () => {
    appConfig = { packageName: 'org.example.tangerine_sef', appName: 'SEF Teach' }
    expect((await apk()).body.statusCode).toBe(200)
  })
  it.each([
    [{ packageName: `org.rti.${SED_BREAKOUT}` }],
    [{ packageName: 'tangerine' }],
    [{ appName: SED_BREAKOUT }],
    [{ appName: 'Form # 2' }],
  ])('refuses app-config %j before any script runs', async (cfg) => {
    appConfig = cfg
    const res = await apk()
    expect(res.body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
  it('refuses a release type that could close the substitution', async () => {
    expect((await apk({ releaseType: 'prod#e id#' })).body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
})

// Version tag and build id reach shell echo, archive paths and `git tag`: a slash or `..` escapes the directory and a leading `-`
// is read as a git option, so both must be plain names (letters, digits, `.`, `_`, `-`, starting with a letter or digit).
const { releasePWA } = require('./releases.js')
const pwa = async (body = {}) => {
  const res = mkRes()
  await releasePWA({ params: { group: GROUP }, body: { releaseType: 'qa', versionTag: '2.1', releaseNotes: 'notes', buildId: 'b1', ...body } }, res)
  return res
}

describe('release version tag and build id are plain names', () => {
  it.each([['2.1'], ['v3.50.2'], ['2023-01-19-17-14-06'], ['rc_4']])('releases a PWA tagged %s', async (versionTag) => {
    const res = await pwa({ versionTag, buildId: 'd575114d-e262-4459-9568-feaad33ebb3e' })
    expect(res.body.statusCode).toBe(200)
    expect(ran('release-pwa')).toHaveLength(1)
  })
  it('keeps free-text release notes', async () => {
    const res = await pwa({ releaseNotes: 'Fixes <b>login</b> & "sync"; see ../notes' })
    expect(res.body.statusCode).toBe(200)
  })
  // A typed version tag is cleaned, not refused: anything outside the name shape becomes `-`, runs of
  // dots collapse, and leading `-`/`.` are dropped. The cleaned tag is what the script and the record get.
  it.each([
    ['v1 beta', 'v1-beta'], ['release - 2', 'release-2'], ['../../../tmp/x', 'tmp-x'], ['a/b', 'a-b'],
    ['-x', 'x'], ['--force', 'force'], ['$(id)', 'id-'], ['1.0; touch /tmp/p', '1.0-touch-tmp-p'],
  ])('cleans PWA version tag %j to %j', async (versionTag, cleaned) => {
    const res = await pwa({ versionTag })
    expect(res.body.statusCode).toBe(200)
    expect(ran('release-pwa')[0].args[4]).toBe(cleaned)
    expect(res.body.versionTag).toBe(cleaned)
  })
  it('cleans the APK version tag the same way', async () => {
    const res = await apk({ versionTag: '../x y' })
    expect(res.body.statusCode).toBe(200)
    expect(ran('release-apk')[0].args[8]).toBe('x-y')
  })
  it.each([
    [{ versionTag: '' }], [{ versionTag: undefined }], [{ versionTag: '..' }], [{ versionTag: '///' }],
    [{ buildId: '../x' }], [{ buildId: '--delete' }], [{ releaseType: '..' }],
  ])('refuses PWA %j when nothing usable is left', async (body) => {
    const res = await pwa(body)
    expect(res.body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
  it('refuses an APK build id that git would read as an option', async () => {
    expect((await apk({ buildId: '--force' })).body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
})

// Audit run-3 #22. The APK's hot-code-push URL is built from T_PROTOCOL, and the update it fetches is
// unsigned: over http anyone on the network path can push app code to every tablet. Owner ruling:
// production always runs https, so refuse an http APK release unless the host is localhost.
describe('APK release refuses an http update URL (audit run-3 #22)', () => {
  it.each([['http', 'example.org'], ['http', 'pro.ddev.site'], ['', 'example.org'], ['ftp', 'example.org']])('refuses %s://%s before any script runs', async (protocol, host) => {
    process.env.T_PROTOCOL = protocol
    process.env.T_HOST_NAME = host
    const res = await apk()
    expect(res.body.statusCode).toBe(400)
    expect(calls).toEqual([])
  })
  it.each([['https', 'example.org'], ['http', 'localhost'], ['http', 'localhost:8080'], ['http', '127.0.0.1']])('releases over %s://%s', async (protocol, host) => {
    process.env.T_PROTOCOL = protocol
    process.env.T_HOST_NAME = host
    const res = await apk()
    expect(res.body.statusCode).toBe(200)
    expect(ran('release-apk')).toHaveLength(1)
  })
})
