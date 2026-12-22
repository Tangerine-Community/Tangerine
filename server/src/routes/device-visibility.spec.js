/**
 * A device an admin cannot see cannot be approved: every refusal in `issue()` records the attempt first
 * (`recordRefusedAttempt`, grants nothing), and `GET /improved-devices/unassigned-users` lists users with no device doc.
 * Load-bearing bound: an attempt is recorded only when `userProfileId` resolves to a real `user-profile` in THIS group.
 */
jest.mock('../create-group-database.js', () => ({
  createServerOnlyGroupDatabase: async () => ({ ok: true }),
  createGroupDatabase: async () => ({ ok: true })
}))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

/** dbName -> Map(docId -> doc), so a write to the wrong database is detectable. */
const stores = {}
const docsOf = (name) => (stores[name] = stores[name] || new Map())

jest.mock('pouchdb', () => {
  return function PouchDB (url) {
    const name = String(url).split('/').filter(Boolean).pop()
    const docs = docsOf(name)
    return {
      dbName: name,
      get: async (id) => {
        if (!docs.has(id)) { throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' }) }
        return JSON.parse(JSON.stringify(docs.get(id)))
      },
      put: async (doc) => { docs.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true, id: doc._id, rev: '2-b' } },
      post: async (doc) => { const id = doc._id || ('doc-' + (docs.size + 1)); docs.set(id, { ...doc, _id: id }); return { ok: true, id } },
      remove: async (doc) => { docs.delete(doc._id); return { ok: true } },
      allDocs: async () => ({ rows: [...docs.values()].map(doc => ({ id: doc._id, doc })) }),
      // Only the one selector the route uses, and it HONOURS THE CURSOR. A mock that ignored
      // `bookmark` and answered every request with page one would let a paging bug through: the route
      // would loop on the same documents and the test would still see the count it expected.
      find: async (opts) => {
        findCalls.push({ limit: opts && opts.limit, bookmark: (opts && opts.bookmark) || null })
        const wanted = opts && opts.selector && opts.selector['form.id']
        const all = [...docs.values()].filter(d => d.form && d.form.id === wanted)
        const from = opts && opts.bookmark ? Number(opts.bookmark) : 0
        const limit = (opts && opts.limit) || all.length
        const rows = all.slice(from, from + limit)
        const next = from + rows.length
        const out = { docs: JSON.parse(JSON.stringify(rows)) }
        // CouchDB always returns a bookmark; there being no more rows is expressed by a short page.
        if (rows.length > 0) { out.bookmark = String(next) }
        return out
      },
      // `userProfiles` is the indexed view the unassigned list reads (key = profile id, value = the doc).
      query: async (view) => {
        queryCalls.push(view)
        if (view !== 'userProfiles') { return { rows: [] } }
        const rows = [...docs.values()].filter(d => d.form && d.form.id === 'user-profile')
          .sort((x, y) => String(x._id).localeCompare(String(y._id)))
          .map(d => ({ id: d._id, key: d._id, value: JSON.parse(JSON.stringify(d)) }))
        return { total_rows: rows.length, rows }
      }
    }
  }
})

// Every `find` the route issues, so a test can assert HOW it reads and not only what it returns.
const findCalls = []
// Every view the route queries.
const queryCalls = []

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const DEVICE = 'device-tablet-7'
const USER = 'user-profile-teacher-1'
const DEVICES_DB = GROUP + '-devices'

const improvedDeviceRoutes = require('./improved-devices.js')
const deviceCredentialRoutes = require('./device-credential-issue.js')

const app = express()
app.use(cookieParser())
app.use(express.json())
// Mounted as express-app.js mounts them, but the issue route has no rate limiter or `hasDeviceOrUploadToken`
// (own suites); the profile-existence check is the bound here and is asserted directly.
app.post('/app/:groupId/device/:deviceId/credential/issue', deviceCredentialRoutes.issue)
app.get('/app/:groupId/improved-devices', isAuthenticated, permitOnGroupIf('can_access_devices'), improvedDeviceRoutes.list)
app.get('/app/:groupId/improved-devices/unassigned-users', isAuthenticated, permitOnGroupIf('can_access_devices'), improvedDeviceRoutes.unassignedUsers)

const tokenFor = (groups) => createLoginJWT({
  username: 'admin',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})
const DEVICE_ADMIN = tokenFor({ [GROUP]: ['can_access_devices'] })
const NOBODY = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({ [OTHER]: ['can_access_devices'] })

const profileDoc = (id, username, name) => ({
  _id: id,
  form: { id: 'user-profile' },
  items: [{ inputs: [{ name: 'username', value: username }, { name: 'name', value: name }] }]
})

/** A group whose registration lock is ON — the configuration that produced the live deadlock. */
const lockGroupWithEntryCode = () => docsOf('groups').set(GROUP, {
  _id: GROUP,
  config: { improvedSync: { entryCode: 'SUNRISE24', registrationMode: 'closed' } }
})

const issueFor = (userProfileId, body = {}) => request(app)
  .post('/app/' + GROUP + '/device/' + DEVICE + '/credential/issue')
  .send({ username: 'teacher1', userProfileId, inventory: { appVersion: '3.50.2' }, ...body })

// On the Windows host a large loopback HTTP response (the ~69 KB capped tests) is intermittently reset
// after ~19 s, outside this code; the failure message says so rather than blaming the cap.
const unassigned = async (token) => {
  const req = request(app).get('/app/' + GROUP + '/improved-devices/unassigned-users')
  try {
    return await (token ? req.set('Authorization', token) : req)
  } catch (e) {
    if (e && e.code === 'ECONNRESET' && process.platform === 'win32') {
      throw new Error('read ECONNRESET on the Windows host, not a route failure: large loopback HTTP ' +
        'responses are intermittently reset after ~19 s on Windows (reproduced without Tangerine code; ' +
        'Linux is clean). Rerun, or run this suite in the container.')
    }
    throw e
  }
}

// The two capped tests call the handler in process (no socket, avoiding the reset above); they assert only
// the payload and how it was read. Who may call the route is covered over HTTP below.
const unassignedInProcess = async () => {
  const res = { statusCode: 200, body: undefined }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  await improvedDeviceRoutes.unassignedUsers({ params: { groupId: GROUP } }, res)
  expect(res.statusCode).toBe(200)
  return res
}

beforeEach(() => {
  for (const name of Object.keys(stores)) { delete stores[name] }
})

describe('a refused issue records the device so an admin can see it', () => {
  it('records the attempt, with the reason, when the registration lock refuses', async () => {
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))

    const res = await issueFor(USER)
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('registration_code_required')

    const device = docsOf(DEVICES_DB).get(DEVICE)
    expect(device).toBeDefined()
    expect(device.type).toBe('improved-device')
    expect(device.authorizedUsers.length).toBe(1)
    expect(device.authorizedUsers[0].userProfileId).toBe(USER)
    expect(device.authorizedUsers[0].refusedReason).toBe('registration_code_required')
    // Never issued, so no issue date — that absence is what marks the row as awaiting approval.
    expect(device.authorizedUsers[0].issuedAt).toBeNull()
    expect(device.authorizedUsers[0].lastAttemptAt).toBeGreaterThan(0)
  })

  it('records the attempt when a trusted user has no renewal proof', async () => {
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))
    docsOf(DEVICES_DB).set('user-trust:' + USER, { _id: 'user-trust:' + USER, syncTrustState: 'trusted' })

    const res = await issueFor(USER)
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('sign_in_required')

    const device = docsOf(DEVICES_DB).get(DEVICE)
    expect(device.authorizedUsers[0].refusedReason).toBe('sign_in_required')
    // The trust the server resolved is carried through, so the row shows the user IS trusted and it
    // is the DEVICE that has nothing — which is the difference that tells an admin what to do.
    expect(device.authorizedUsers[0].trustState).toBe('trusted')
  })

  it('shows the refused device in the listing an admin actually opens', async () => {
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))
    await issueFor(USER)

    const res = await request(app).get('/app/' + GROUP + '/improved-devices').set('Authorization', DEVICE_ADMIN)
    expect(res.status).toBe(200)
    expect(res.body.length).toBe(1)
    expect(res.body[0].deviceId).toBe(DEVICE)
    expect(res.body[0].authorizedUsers[0].refusedReason).toBe('registration_code_required')
  })

  it('records the inventory it was sent, so the listing can identify the tablet', async () => {
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))
    await issueFor(USER, { inventory: { appVersion: '3.50.2', androidVersion: '13' } })

    const device = docsOf(DEVICES_DB).get(DEVICE)
    expect(device.inventory.appVersion).toBe('3.50.2')
    expect(device.inventory.androidVersion).toBe('13')
    expect(device.inventory.lastSeen).toBeGreaterThan(0)
  })

  it('keeps a prior issuedAt rather than overwriting it on a later refusal', async () => {
    lockGroupWithEntryCode()
    docsOf(GROUP).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))
    docsOf(DEVICES_DB).set(DEVICE, {
      _id: DEVICE,
      type: 'improved-device',
      authorizedUsers: [{ username: 'teacher1', userProfileId: USER, trustState: 'unconfirmed', issuedAt: 111, lastAccessAt: 222 }]
    })

    await issueFor(USER)
    const binding = docsOf(DEVICES_DB).get(DEVICE).authorizedUsers[0]
    expect(binding.issuedAt).toBe(111)
    expect(binding.lastAccessAt).toBe(222)
    expect(binding.refusedReason).toBe('registration_code_required')
  })

  // Only an existing profile of this group is recorded.
  it('records NOTHING when the profile id does not exist in this group', async () => {
    lockGroupWithEntryCode()
    const res = await issueFor('user-profile-invented')
    expect(res.status).toBe(403)
    expect(docsOf(DEVICES_DB).has(DEVICE)).toBe(false)
  })

  it('records NOTHING when the id names a document that is not a user profile', async () => {
    lockGroupWithEntryCode()
    docsOf(GROUP).set('response-1', { _id: 'response-1', form: { id: 'student-registration' } })
    const res = await issueFor('response-1')
    expect(res.status).toBe(403)
    expect(docsOf(DEVICES_DB).has(DEVICE)).toBe(false)
  })

  it('records nothing when the profile lives in another group', async () => {
    lockGroupWithEntryCode()
    docsOf(OTHER).set(USER, profileDoc(USER, 'teacher1', 'Amina Said'))
    await issueFor(USER)
    expect(docsOf(DEVICES_DB).has(DEVICE)).toBe(false)
    expect(docsOf(OTHER + '-devices').has(DEVICE)).toBe(false)
  })
})

describe('unassigned users — the ones no device row can ever show', () => {
  const seedProfiles = () => {
    docsOf(GROUP).set('p1', profileDoc('p1', 'aisha', 'Aisha Abdalla'))
    docsOf(GROUP).set('p2', profileDoc('p2', 'juma', 'Juma Bakari'))
    docsOf(GROUP).set('p3', profileDoc('p3', 'zawadi', 'Zawadi Moyo'))
  }

  it('lists every user profile when no device exists at all', async () => {
    seedProfiles()
    const res = await unassigned(DEVICE_ADMIN)
    expect(res.status).toBe(200)
    expect(res.body.users.map(u => u.username)).toEqual(['aisha', 'juma', 'zawadi'])
    expect(res.body.truncated).toBe(false)
  })

  it('excludes a user already bound to a device, refused attempts included', async () => {
    seedProfiles()
    docsOf(DEVICES_DB).set(DEVICE, {
      _id: DEVICE,
      type: 'improved-device',
      authorizedUsers: [{ userProfileId: 'p2', trustState: 'unconfirmed', refusedReason: 'registration_code_required' }]
    })
    const res = await unassigned(DEVICE_ADMIN)
    expect(res.body.users.map(u => u.username)).toEqual(['aisha', 'zawadi'])
  })

  it('reports trust already set for a user who has no device', async () => {
    seedProfiles()
    docsOf(DEVICES_DB).set('user-trust:p1', { _id: 'user-trust:p1', syncTrustState: 'trusted' })
    const res = await unassigned(DEVICE_ADMIN)
    expect(res.body.users.find(u => u.username === 'aisha').trustState).toBe('trusted')
    expect(res.body.users.find(u => u.username === 'juma').trustState).toBeNull()
  })

  it('ignores documents that are not user profiles', async () => {
    seedProfiles()
    docsOf(GROUP).set('r1', { _id: 'r1', form: { id: 'student-registration' } })
    const res = await unassigned(DEVICE_ADMIN)
    expect(res.body.users.length).toBe(3)
  })

  it('reads only the named group', async () => {
    seedProfiles()
    docsOf(OTHER).set('p9', profileDoc('p9', 'stranger', 'Not Here'))
    const res = await unassigned(DEVICE_ADMIN)
    expect(res.body.users.map(u => u.username)).not.toContain('stranger')
  })

  it('answers the first 50 by username, with the real total and truncated', async () => {
    for (let i = 0; i < 120; i++) { docsOf(GROUP).set('p' + String(i).padStart(3, '0'), profileDoc('p' + String(i).padStart(3, '0'), 'user' + String(i).padStart(3, '0'), 'User ' + i)) }
    docsOf(DEVICES_DB).set(DEVICE, { _id: DEVICE, type: 'improved-device', authorizedUsers: [{ userProfileId: 'p000' }] })
    const res = await unassignedInProcess()
    expect(res.body.users.length).toBe(50)
    expect(res.body.users[0].username).toBe('user001')
    expect(res.body.total).toBe(119)
    expect(res.body.limit).toBe(50)
    expect(res.body.truncated).toBe(true)
  })

  it('reads the indexed userProfiles view, never a Mango scan', async () => {
    seedProfiles()
    findCalls.length = 0
    queryCalls.length = 0
    await unassigned(DEVICE_ADMIN)
    expect(findCalls.length).toBe(0)
    expect(queryCalls).toContain('userProfiles')
  })

  it('a small group is complete: total equals the users shown, not truncated', async () => {
    seedProfiles()
    const res = await unassigned(DEVICE_ADMIN)
    expect(res.body.users.length).toBe(3)
    expect(res.body.total).toBe(3)
    expect(res.body.truncated).toBe(false)
  })

  it('refuses a session without can_access_devices', async () => {
    seedProfiles()
    const res = await unassigned(NOBODY)
    expect(res.status).toBe(403)
  })

  it('refuses a session holding the permission on a different group', async () => {
    seedProfiles()
    const res = await unassigned(STRANGER)
    expect(res.status).toBe(403)
  })

  it('refuses an unauthenticated request', async () => {
    seedProfiles()
    const res = await unassigned(null)
    expect(res.status).toBe(401)
  })
})

/**
 * Template check (Karma cannot read source text): every `user` reference in either users table must sit inside
 * the element declaring the loop variable, or the change-detection pass aborts and the whole screen renders blank.
 */
describe('improved-devices template: user references stay inside their ngFor', () => {
  const fs = require('fs')
  const path = require('path')

  const templatePath = path.join(__dirname, '..', '..', '..', 'editor', 'src', 'app', 'groups',
    'group-improved-devices', 'group-improved-devices.component.html')
  // Comments mention `user` freely and render nothing.
  const template = fs.readFileSync(templatePath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')

  // Every `<table class="users" ...>` block in the template, one string each.
  function usersTables () {
    const tables = []
    const open = /<table class="users"/g
    let m
    while ((m = open.exec(template)) !== null) {
      const end = template.indexOf('</table>', m.index)
      expect(end).toBeGreaterThan(m.index)
      tables.push(template.slice(m.index, end))
    }
    return tables
  }

  // The span of the element carrying `*ngFor="let user of ..."`, nesting-aware on its tag name.
  function loopScope (table) {
    const declaration = /<([a-zA-Z-]+)([^>]*\*ngFor="let user of [^"]+"[^>]*)>/.exec(table)
    expect(declaration).not.toBeNull()
    const tag = declaration[1]
    const start = declaration.index + declaration[0].length
    let depth = 1
    let cursor = start
    while (depth > 0) {
      const next = new RegExp('<(/?)' + tag + '[\s>/]', 'g')
      next.lastIndex = cursor
      const hit = next.exec(table)
      if (!hit) { break }
      depth += hit[1] === '/' ? -1 : 1
      cursor = hit.index + hit[0].length
    }
    expect(depth).toBe(0)
    return { start, end: cursor }
  }

  it('finds both users tables', () => {
    expect(usersTables().length).toBe(2)
  })

  it.each([0, 1])('leaves no user reference outside the loop in table %i', (index) => {
    const table = usersTables()[index]
    const scope = loopScope(table)
    // `user.`, `user)` and `user,` are the three ways this template reads the loop variable; the
    // declaration itself (`let user of`) and class names like `user-link` are deliberately not matched.
    const reference = /\buser\s*[.),]/g
    const strays = []
    let m
    while ((m = reference.exec(table)) !== null) {
      if (m.index < scope.start || m.index > scope.end) {
        strays.push(table.slice(Math.max(0, m.index - 60), m.index + 20).trim())
      }
    }
    expect(strays).toEqual([])
  })

  it('refusalNote and neverIssued survive being handed nothing, so one stray cannot blank a screen', () => {
    const source = fs.readFileSync(templatePath.replace('.html', '.ts'), 'utf8')
    expect(source).toMatch(/refusalNote\s*\(user: DeviceUser\): string \{[\s\S]{0,400}?if \(!user\) \{ return '' \}/)
    expect(source).toMatch(/neverIssued\s*\(user: DeviceUser\): boolean \{ return !user \|\| !user\.issuedAt \}/)
  })
})
