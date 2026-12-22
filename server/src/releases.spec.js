/**
 * Publishing an APK, a PWA and an online survey app: request values (`buildId`, `versionTag`, `appName`, `uploadKey`, ...) must never reach a shell.
 * `sanitize-filename` is not a shell guard; the routes use `execFile` with an argument array, and these assertions read the argument vector.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const calls = { exec: [], execFile: [] }
jest.mock('child_process', () => ({
  exec: (cmd, cb) => { calls.exec.push(cmd); if (cb) { cb(null, { stdout: '', stderr: '' }) } },
  execFile: (file, args, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {} }
    calls.execFile.push({ file, args, options })
    if (cb) { calls.failWith ? cb(calls.failWith) : cb(null, { stdout: '', stderr: '' }) }
  }
}))

const removed = []
jest.mock('fs-extra', () => ({
  readFile: async () => JSON.stringify({ packageName: 'org.rti.tangerine', appName: 'Tangerine' }),
  remove: async (p) => { removed.push(p) },
  appendFile: async () => {}
}))

const groups = new Map()
jest.mock('./db.js', () => jest.fn().mockImplementation(() => ({
  async get (id) {
    if (!groups.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return groups.get(id)
  },
  async put (doc) { groups.set(doc._id, doc); return { ok: true } },
  async allDocs () { return { rows: [] } }
})))

const stamped = []
jest.mock('./forms/form-version', () => ({
  stampFormVersions: (opts) => { stamped.push({ ...opts, execsBefore: calls.execFile.length }) },
  versionAt: () => '2026-11-26-14-30-05'
}))

const { releaseAPK, releasePWA, releaseOnlineSurveyApp, unreleaseOnlineSurveyApp } = require('./releases.js')

const GROUP = 'group-a'
/** A real online-survey upload key -- `publishSurvey` mints a uuidV4; the release guard requires one. */
const KEY = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
/** What an attacker puts in a field that is about to be concatenated into a command. */
const PAYLOADS = [
  '1.0.0; touch /tmp/pwned',
  '1.0.0 && touch /tmp/pwned',
  '$(touch /tmp/pwned)',
  '`touch /tmp/pwned`',
  '1.0.0 | touch /tmp/pwned'
]

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (c) => { res.statusCode = c; return res }
  res.send = (b) => { res.body = b; return res }
  res.sendStatus = (c) => { res.statusCode = c; return res }
  return res
}

/** Every shell command this request produced, from either launcher, as one flat list of strings. */
const shellStrings = () => [
  ...calls.exec,
  // An argument vector has no shell, but if a value ever moved back into `file` it would show here.
  ...calls.execFile.map(c => c.file)
]

/** Everything that was handed to a launcher, including argument vectors, for the "arrived intact" check. */
const everything = () => JSON.stringify([calls.exec, calls.execFile, removed])

beforeEach(() => {
  calls.exec.length = 0
  calls.execFile.length = 0
  calls.failWith = null
  removed.length = 0
  stamped.length = 0
  groups.clear()
  groups.set(GROUP, { _id: GROUP, groupName: GROUP })
  process.env.T_PROTOCOL = 'https'
  process.env.T_HOST_NAME = 'example.org'
})

describe.each(PAYLOADS)('a release field carrying %s', (payload) => {

  it('does not become part of a shell command when releasing an APK', async () => {
    const res = mkRes()
    await releaseAPK({ params: { group: GROUP }, body: { releaseType: 'prod', versionTag: payload, releaseNotes: 'x', buildId: 'b1' } }, res, () => {})
    for (const cmd of shellStrings()) { expect(cmd).not.toContain('touch') }
    // The version tag is cleaned to a plain name (releases-sed-values.spec.js) before it is forwarded.
    expect(res.body.statusCode).toBe(200)
    expect(everything()).not.toContain('touch /tmp/pwned')
  })

  it('does not become part of a shell command when releasing a PWA', async () => {
    await releasePWA({ params: { group: GROUP }, body: { releaseType: 'prod', versionTag: '1.0', releaseNotes: 'x', buildId: payload } }, mkRes())
    for (const cmd of shellStrings()) { expect(cmd).not.toContain('touch') }
  })

  it('does not become part of a shell command when releasing an online survey app', async () => {
    // Payload rides in appName (a forwarded field); uploadKey must be a valid key or the guard 400s
    // before anything runs -- which is itself protection, but we want to prove the shell stays clean.
    await releaseOnlineSurveyApp({
      params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod', appName: payload, uploadKey: KEY },
      body: {}
    }, mkRes())
    for (const cmd of shellStrings()) { expect(cmd).not.toContain('touch') }
  })

  it('does not become part of a shell command through the `locked` flag, which was never sanitised at all', async () => {
    await releaseOnlineSurveyApp({
      params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod', appName: 'Survey', uploadKey: KEY },
      body: { locked: payload }
    }, mkRes())
    for (const cmd of shellStrings()) { expect(cmd).not.toContain('touch') }
  })

  it('does not become part of a shell command when tagging the release in git', async () => {
    // saveReleaseInfo runs `cd <group> && git tag <buildId>` after every APK and PWA release.
    await releasePWA({ params: { group: GROUP }, body: { releaseType: 'prod', versionTag: '1.0', releaseNotes: 'x', buildId: payload } }, mkRes())
    for (const cmd of shellStrings()) { expect(cmd).not.toContain('touch') }
  })
})

describe('form-version is stamped by prod and survey releases only, before the release copies the forms', () => {
  const groupDir = `/tangerine/groups/${GROUP}`

  it('stamps every form with the release version tag (never the secret build id) before a prod PWA release', async () => {
    await releasePWA({ params: { group: GROUP }, body: { releaseType: 'prod', versionTag: '2.1', buildId: 'b1' } }, mkRes())
    expect(stamped).toEqual([{ groupDir, version: '2.1', execsBefore: 0 }])
  })

  it('stamps every form before a prod APK build', async () => {
    await releaseAPK({ params: { group: GROUP }, body: { releaseType: 'prod', versionTag: '2.1', buildId: 'b2' } }, mkRes(), () => {})
    expect(stamped).toEqual([{ groupDir, version: '2.1', execsBefore: 0 }])
  })

  it('stamps nothing on a qa release', async () => {
    await releasePWA({ params: { group: GROUP }, body: { releaseType: 'qa', versionTag: '2.1', buildId: 'b3' } }, mkRes())
    await releaseAPK({ params: { group: GROUP }, body: { releaseType: 'qa', versionTag: '2.1', buildId: 'b4' } }, mkRes(), () => {})
    expect(stamped).toEqual([])
    expect(calls.execFile.some(c => String(c.file).includes('release-pwa'))).toBe(true)
  })

  it('stamps only the released form, with the release time, before an online survey release of any type', async () => {
    await releaseOnlineSurveyApp({ params: { groupId: GROUP, formId: 'form-1', releaseType: 'qa', appName: 'S', uploadKey: KEY }, body: {} }, mkRes())
    expect(stamped).toEqual([{ groupDir, formIds: ['form-1'], version: '2026-11-26-14-30-05', execsBefore: 0 }])
  })
})

describe('the releases still do what they are for', () => {

  it('runs the APK build script with the group, the config and the version as arguments', async () => {
    const res = mkRes()
    await releaseAPK({ params: { group: GROUP }, body: { releaseType: 'prod', versionTag: '2.1', releaseNotes: 'notes', buildId: 'build-7' } }, res, () => {})
    const call = calls.execFile.find(c => String(c.file).includes('release-apk'))
    expect(call).toBeTruthy()
    expect(call.args).toEqual([GROUP, `/tangerine/groups/${GROUP}/client`, 'prod', 'https', 'example.org', 'org.rti.tangerine', 'Tangerine', 'build-7', '2.1'])
    expect(res.body).toEqual(expect.objectContaining({ statusCode: 200, buildId: 'build-7' }))
  })

  it('runs the PWA release with the same shape, and records the release on the group', async () => {
    const res = mkRes()
    await releasePWA({ params: { group: GROUP }, body: { releaseType: 'qa', versionTag: '2.1', releaseNotes: 'notes', buildId: 'build-8' } }, res)
    const call = calls.execFile.find(c => String(c.file).includes('release-pwa'))
    expect(call.args).toEqual([GROUP, `/tangerine/groups/${GROUP}/client`, 'qa', 'build-8', '2.1'])
    expect(groups.get(GROUP).releases).toEqual([expect.objectContaining({ build: 'PWA', releaseType: 'qa', buildId: 'build-8', versionTag: '2.1' })])
    expect(res.body.statusCode).toBe(200)
  })

  it('tells the editor a PWA release of this group is already running, instead of a generic failure', async () => {
    // release-pwa.sh refuses a second release of the same group while the first holds its lock.
    const busy = new Error('Command failed: release-pwa')
    busy.code = 1
    busy.stdout = "RELEASE_DIRECTORY: x\nERROR: Another PWA release for group 'group-a' is already in progress. Please try again in 2 minutes.\n"
    calls.failWith = busy
    const res = mkRes()
    await releasePWA({ params: { group: GROUP }, body: { releaseType: 'qa', versionTag: '2.2', releaseNotes: '', buildId: 'build-9' } }, res)
    expect(res.body).toEqual({ statusCode: 409, data: 'Another PWA release for this group is already in progress. Please try again in 2 minutes.' })
    expect(groups.get(GROUP).releases).toBeUndefined()
  })

  it('still answers 500 for any other failed PWA release', async () => {
    const broken = new Error('Command failed: release-pwa')
    broken.code = 1
    broken.stdout = 'RELEASE_DIRECTORY: x\n'
    calls.failWith = broken
    const res = mkRes()
    await releasePWA({ params: { group: GROUP }, body: { releaseType: 'qa', versionTag: '2.3', releaseNotes: '', buildId: 'build-10' } }, res)
    expect(res.body.statusCode).toBe(500)
  })

  it('runs the online survey release with its form, app name and upload key', async () => {
    const res = mkRes()
    await releaseOnlineSurveyApp({
      params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod', appName: 'My Survey', uploadKey: KEY },
      body: { locked: true }
    }, res)
    const call = calls.execFile.find(c => String(c.file).includes('release-online-survey-app'))
    expect(call.args).toEqual([GROUP, 'form-1', 'prod', 'My Survey', KEY, 'true'])
    expect(res.body.statusCode).toBe(200)
  })

  it('keeps an app name with spaces intact, which is why quoting was there in the first place', async () => {
    await releaseOnlineSurveyApp({
      params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod', appName: 'Grade 3 Reading', uploadKey: KEY },
      body: {}
    }, mkRes())
    const call = calls.execFile.find(c => String(c.file).includes('release-online-survey-app'))
    expect(call.args).toContain('Grade 3 Reading')
  })

  it('REFUSES to release when the uploadKey is not a real key -- the survey-silently-unsubmittable guard', async () => {
    // Each of these is a way the served app-config ended up with a key that never matches the group
    // doc's stored key, so every submission 401s. The release must fail LOUDLY, not ship a broken app.
    for (const bad of ['UPLOAD_KEY', '', 'undefined', 'not-a-uuid', undefined]) {
      calls.execFile.length = 0
      const res = mkRes()
      await releaseOnlineSurveyApp({
        params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod', appName: 'Survey' },
        body: { uploadKey: bad }
      }, res)
      expect(res.body.statusCode).toBe(400)
      // and it never reached the release script.
      expect(calls.execFile.find(c => String(c.file).includes('release-online-survey-app'))).toBeFalsy()
    }
  })

  it('admits a real uuid upload key (admit case for the guard)', async () => {
    const res = mkRes()
    await releaseOnlineSurveyApp({
      params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod', appName: 'Survey' },
      body: { uploadKey: KEY }
    }, res)
    expect(res.body.statusCode).toBe(200)
    expect(calls.execFile.find(c => String(c.file).includes('release-online-survey-app'))).toBeTruthy()
  })

  it('unreleases by removing the directory, without a shell and without escaping the releases tree', async () => {
    const res = mkRes()
    await unreleaseOnlineSurveyApp({ params: { groupId: GROUP, formId: 'form-1', releaseType: 'prod' } }, res)
    expect(removed).toEqual([`/tangerine/client/releases/prod/online-survey-apps/${GROUP}/form-1`])
    expect(shellStrings().join(' ')).not.toContain('rm')
    expect(res.body.statusCode).toBe(200)
  })

  it('refuses an unrelease whose ids would climb out of the releases tree, and removes nothing', async () => {
    const res = mkRes()
    await unreleaseOnlineSurveyApp({ params: { groupId: '..', formId: '..', releaseType: 'prod' } }, res)
    expect(removed).toEqual([])
    expect(res.body.statusCode).toBe(500)
  })
})
