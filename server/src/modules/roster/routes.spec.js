/**
 * The per-user rate limiter (`middleware/rate-limit-auth.js`) is disabled here and must be set before the router is
 * required: it would 429 these many requests and its timer keeps jest alive. It has its own spec.
 */
process.env.T_RATE_LIMIT_DISABLED = 'true'

/**
 * Envelope validation, the mount itself, and the permission gate.
 *
 * The mount is tested here because it was once wrong in a way no service spec could catch: without
 * `mergeParams` every handler saw `req.params.group === undefined` while this file stayed green.
 */

// A per-test in-memory group database. `global.__rosterTestDocs` is the whole store, so a test can seed
// a document (or leave it absent) without a CouchDB.
jest.mock('../../db.js', () => function FakeDB () {
  return {
    get: async (id) => {
      // A test can hold every import open on its first read, to see what a second one meets meanwhile.
      if (global.__rosterTestGate) await global.__rosterTestGate
      const docs = global.__rosterTestDocs || {}
      if (!docs[id]) { const e = new Error('missing'); e.status = 404; throw e }
      return docs[id]
    },
    put: async (doc) => {
      global.__rosterTestDocs = Object.assign({}, global.__rosterTestDocs, { [doc._id]: Object.assign({}, doc, { _rev: '2-x' }) })
      return { ok: true }
    },
    bulkDocs: async (list) => {
      const docs = Object.assign({}, global.__rosterTestDocs)
      list.forEach(d => { docs[d._id] = d })
      global.__rosterTestDocs = docs
      return list.map(() => ({ ok: true }))
    },
    // Enough Mango for the reconciler's two selectors. Dispatching on them rather than returning
    // everything means a change to either selector shows up here instead of passing silently.
    find: async ({ selector }) => {
      const all = Object.values(global.__rosterTestDocs || {})
      if (selector.type === 'case') return { docs: all.filter(d => d.type === 'case') }
      if (selector.rosterStudentCore === true) return { docs: all.filter(d => d.rosterStudentCore === true) }
      if (selector.rosterClass === true) return { docs: all.filter(d => d.rosterClass === true) }
      return { docs: [] }
    },
    // `responsesByFormId` is the view the registration-token service reads profiles through.
    query: async (view, options = {}) => {
      if (view !== 'responsesByFormId') return { rows: [] }
      const all = Object.values(global.__rosterTestDocs || {})
      return { rows: all.filter(d => d.form && d.form.id === options.key).map(d => ({ id: d._id, doc: d })) }
    }
  }
})

// Case definitions are group content on disk; a route test has no group directory.
jest.mock('./services/case-definitions', () => ({
  loadCaseDefinitions: async () => global.__rosterTestCaseDefinitions || []
}))
jest.mock('tangy-log', () => ({ log: { info () {}, error () {} }, clog () {} }))
// The trust store lives in `{group}-devices`, which these route tests do not stand up. Everyone the
// fixtures name is trusted, so a route test sees the roster rule alone; the trust rule is tested in
// `access-user-ids/reconcile.spec.js` and `routes/user-trust-doors.spec.js`.
jest.mock('../../routes/device-credential-issue.js', () => Object.assign({}, jest.requireActual('../../routes/device-credential-issue.js'), {
  readUserTrustSets: async () => ({ trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }),
  // Per-user trust, for the period-close lock. `global.__rosterTestTrust` is `{ profileId: state }`.
  readUserTrust: async (groupId, id) => (global.__rosterTestTrust || {})[id] || null,
  writeUserTrust: async (groupId, id, state) => { global.__rosterTestTrust = Object.assign({}, global.__rosterTestTrust, { [id]: state }) }
}))
jest.mock('../../middleware/is-authenticated.js', () => (req, res, next) => {
  // Tests that exercise the permission gate set this; the envelope tests never reach it.
  req.user = global.__rosterTestUser
  next()
})

// Real store, except that a test may stand in a location list without touching the filesystem.
jest.mock('./services/location-store', () => {
  const actual = jest.requireActual('./services/location-store')
  return Object.assign({}, actual, {
    readList: (...args) => {
      if (global.__rosterTestListError) {
        const e = global.__rosterTestListError
        return Promise.reject(e instanceof Error ? e : new Error(e))
      }
      // Per-name, for handlers that read more than one list -- the geo list AND the curriculum list. Keyed
      // BY NAME because `__rosterTestList` alone hands the same list to both, which would let a curriculum
      // test pass against a list of schools.
      const listName = args[1]
      if (global.__rosterTestLists !== undefined && listName !== undefined) {
        return Promise.resolve(global.__rosterTestLists[listName])
      }
      if (global.__rosterTestList !== undefined) return Promise.resolve(global.__rosterTestList)
      return actual.readList(...args)
    },
    writeList: (...args) => {
      if (global.__rosterTestWrites) {
        global.__rosterTestWrites.push(args)
        return Promise.resolve()
      }
      return actual.writeList(...args)
    }
  })
})

const { readEnvelope, SCHEMA_VERSION, MAX_ROWS } = require('./routes')
const { SERVICE_ACCOUNT_ID } = require('./services/service-account')

const fakeRes = () => {
  const res = { statusCode: 200, body: null }
  res.status = code => { res.statusCode = code; return res }
  res.send = body => { res.body = body; return res }
  return res
}

describe('readEnvelope', () => {
  it('accepts a well-formed envelope and applies option defaults', () => {
    const res = fakeRes()
    const result = readEnvelope({ body: { rosterSchemaVersion: SCHEMA_VERSION, rows: [] } }, res)

    expect(result).not.toBeNull()
    expect(result.options).toMatchObject({ dryRun: true, reconcile: 'additive', allowUnsafe: false })
  })

  it('defaults to a dry run, so a careless caller cannot write by omission', () => {
    const result = readEnvelope({ body: { rows: [] } }, fakeRes())
    expect(result.options.dryRun).toBe(true)
  })

  it('defaults reconcile to additive, so a partial file cannot close absent memberships', () => {
    const result = readEnvelope({ body: { rows: [] } }, fakeRes())
    expect(result.options.reconcile).toBe('additive')
  })

  it('lets the caller opt into applying', () => {
    const result = readEnvelope({ body: { rows: [], options: { dryRun: false } } }, fakeRes())
    expect(result.options.dryRun).toBe(false)
  })

  it('rejects a missing rows array', () => {
    const res = fakeRes()
    expect(readEnvelope({ body: {} }, res)).toBeNull()
    expect(res.statusCode).toBe(400)
    expect(res.body.code).toBe('ROWS_REQUIRED')
  })

  it('rejects an oversized batch and says how big it was', () => {
    const res = fakeRes()
    const rows = new Array(MAX_ROWS + 1).fill({})
    expect(readEnvelope({ body: { rows } }, res)).toBeNull()
    expect(res.body.code).toBe('BATCH_TOO_LARGE')
    expect(res.body.message).toContain(String(MAX_ROWS + 1))
  })

  it('rejects an incompatible major schema version', () => {
    const res = fakeRes()
    expect(readEnvelope({ body: { rosterSchemaVersion: '2.0', rows: [] } }, res)).toBeNull()
    expect(res.body.code).toBe('SCHEMA_VERSION_UNSUPPORTED')
  })

  it('accepts a newer minor version of the same major', () => {
    expect(readEnvelope({ body: { rosterSchemaVersion: '1.7', rows: [] } }, fakeRes())).not.toBeNull()
  })

  it('accepts an absent version, for a caller that has not been updated', () => {
    expect(readEnvelope({ body: { rows: [] } }, fakeRes())).not.toBeNull()
  })

  // Owner, 2026-11-13: a spreadsheet formula is never imported. A cell starting with "=" is an error on
  // its file line, and nothing in the batch is written until the file is fixed.
  it('refuses a cell that starts with "=" and forces a dry run', () => {
    const rows = [
      { sourcedId: 'SIS-1', student_name: 'Amina', _sourceLine: 2 },
      { sourcedId: 'SIS-2', student_name: '=1+1 Zz', _sourceLine: 3 }
    ]
    const result = readEnvelope({ body: { rows, options: { dryRun: false } } }, fakeRes())
    expect(result.options.dryRun).toBe(true)
    expect(result.formulaErrors).toEqual([expect.objectContaining({
      rowIndex: 1, sourceLine: 3, code: 'FORMULA_CELL', field: 'student_name', value: '=1+1 Zz'
    })])
  })

  it('lets a clean batch apply, and a "=" inside a value is not a formula', () => {
    const rows = [{ sourcedId: 'SIS-1', student_name: 'A=B', _sourceLine: 2 }]
    const result = readEnvelope({ body: { rows, options: { dryRun: false } } }, fakeRes())
    expect(result.options.dryRun).toBe(false)
    expect(result.formulaErrors).toEqual([])
  })
})

/**
 * The mount itself plus the permission gate. A plain express.Router() under '/api/:group/roster' drops `group` from
 * req.params, and isAuthenticated alone would let any group member import a roster; hence a real app and controlled permissions.
 */
describe('register (mounted for real)', () => {
  const express = require('express')
  const request = require('supertest')

  const appWith = permissions => {
    global.__rosterTestUser = {
      username: 'tester',
      sitewidePermissions: [],
      groupPermissions: [{ groupName: 'group-abc', permissions }]
    }
    const app = express()
    const { register } = require('./routes')
    register(app, { tangyModules: null, isEnabled: async () => true })
    return app
  }

  afterEach(() => {
    delete global.__rosterTestUser
    delete global.__rosterTestList
    delete global.__rosterTestLists
    delete global.__rosterTestListError
    delete global.__rosterTestDocs
    delete global.__rosterTestCaseDefinitions
  })

  // The add-on must be able to refuse Apply and say why. An import on a group with no service account
  // produces records with an unresolvable `createdBy` that reach nobody, and nothing later detects it.
  describe('module gate', () => {
    const gated = (isEnabled) => {
      global.__rosterTestUser = { username: 'tester', sitewidePermissions: [], groupPermissions: [{ groupName: 'group-abc', permissions: ['can_view_roster', 'can_import_roster'] }] }
      const app = express()
      require('./routes').register(app, { tangyModules: null, isEnabled })
      return app
    }

    it('refuses every roster route with 404 when roster is off for the group', async () => {
      const asked = []
      const res = await request(gated(async (g) => { asked.push(g); return false })).get('/api/v1/group-abc/roster/status')
      expect(res.status).toBe(404)
      expect(res.body).toEqual({ ok: false, code: 'NOT_FOUND', message: 'roster is not enabled for this group' })
      expect(asked).toEqual(['group-abc'])
    })

    it('admits the request when roster is on for the group', async () => {
      const res = await request(gated(async () => true)).get('/api/v1/group-abc/roster/status')
      expect(res.status).toBe(200)
      expect(res.body.serviceAccountId).toBe(SERVICE_ACCOUNT_ID)
    })

    it('leaves POST /guard open with roster off: the write guard covers every group', async () => {
      const isEnabled = jest.fn(async () => false)
      const res = await request(gated(isEnabled)).post('/api/v1/group-abc/roster/guard')
      expect(res.body.code).not.toBe('NOT_FOUND')
      expect(isEnabled).not.toHaveBeenCalled()
    })
  })

  it('reports that the service account is missing', async () => {
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
    expect(res.body.serviceAccountInstalled).toBe(false)
    expect(res.body.serviceAccountId).toBe(SERVICE_ACCOUNT_ID)
  })

  it('reports that the service account is installed', async () => {
    global.__rosterTestDocs = { [SERVICE_ACCOUNT_ID]: { _id: SERVICE_ACCOUNT_ID } }
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
    expect(res.body.serviceAccountInstalled).toBe(true)
  })

  it('installs the service account, and is idempotent', async () => {
    const app = appWith(['can_import_roster'])
    const first = await request(app).post('/api/v1/group-abc/roster/service-account')
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ ok: true, outcome: 'created', _id: SERVICE_ACCOUNT_ID })
    const second = await request(app).post('/api/v1/group-abc/roster/service-account')
    expect(second.body).toMatchObject({ outcome: 'unchanged' })
  })

  /**
   * `GET /curriculum` — the vocabulary a Classes file is written in; the Classes tab builds its dropdowns from it,
   * so a wrong or empty answer fails silently.
   */
  describe('GET /curriculum', () => {
    const GROUPED_LIST = {
      locationsLevels: ['Grade', 'Group', 'Subject'],
      locations: {
        grade2: {
          id: 'grade2',
          label: 'Grade 2',
          level: 'Grade',
          parent: '',
          children: {
            'grade2-awali': {
              id: 'grade2-awali',
              label: 'Awali',
              level: 'Group',
              parent: 'grade2',
              order: 1,
              children: {
                s1: { id: 's1', label: 'Kusoma', level: 'Subject', parent: 'grade2-awali', formId: 'form-a', children: {} }
              }
            },
            'grade2-empty': {
              id: 'grade2-empty', label: 'Kati', level: 'Group', parent: 'grade2', order: 2, children: {}
            }
          }
        }
      }
    }

    it('returns the grades, their groups and each group’s formIds', async () => {
      global.__rosterTestLists = { 'class-curriculum-list': GROUPED_LIST }
      const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/curriculum')

      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ ok: true, exists: true, levels: ['Grade', 'Group', 'Subject'] })
      expect(res.body.grades).toHaveLength(1)
      expect(res.body.grades[0].groups.map(group => group.id)).toEqual(['grade2-awali', 'grade2-empty'])
      expect(res.body.grades[0].groups[0].formIds).toEqual(['form-a'])
    })

    // A group binding no curriculum produces a class that assesses nothing and reports success. The
    // screen can only warn about it if the read carries the problem, so it travels with the vocabulary.
    it('carries the list’s own problems, not just its contents', async () => {
      global.__rosterTestLists = { 'class-curriculum-list': GROUPED_LIST }
      const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/curriculum')

      expect(res.body.problems.map(problem => problem.code)).toContain('GROUP_HAS_NO_SUBJECT')
    })

    // Says what is missing and what to create. `ok: true` because the group genuinely has no list -- that
    // is an answer, and a 500 would read to the tab as "the module is broken".
    it('answers ok with exists:false when the group has no curriculum list', async () => {
      global.__rosterTestLists = {}
      const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/curriculum')

      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ ok: true, exists: false, list: 'class-curriculum-list' })
      expect(res.body.grades).toEqual([])
      expect(res.body.problems[0].code).toBe('CURRICULUM_LIST_MISSING')
    })

    it('is a read, so viewing is enough and importing is not required', async () => {
      global.__rosterTestLists = { 'class-curriculum-list': GROUPED_LIST }
      const res = await request(appWith([])).get('/api/v1/group-abc/roster/curriculum')
      expect(res.status).toBe(403)
    })
  })

  describe('templates and students', () => {
    const CORE_TEMPLATE = {
      form: { id: 'student-registration' },
      collection: 'TangyFormResponse',
      items: [{ inputs: [{ name: 'student_name', value: '' }, { name: 'school', value: '' }] }]
    }

    const ready = () => {
      global.__rosterTestDocs = {
        [SERVICE_ACCOUNT_ID]: { _id: SERVICE_ACCOUNT_ID },
        'roster-template:student-registration': {
          _id: 'roster-template:student-registration', formId: 'student-registration', template: CORE_TEMPLATE
        }
      }
      global.__rosterTestList = {
        locationsLevels: ['School'],
        locations: { SKMMS265: { id: 'SKMMS265', label: 'BOPWE', level: 'School', parent: '', children: {} } }
      }
    }

    it('stores a generated template', async () => {
      global.__rosterTestDocs = {}
      const res = await request(appWith(['can_import_roster']))
        .put('/api/v1/group-abc/roster/templates/student-registration')
        .send({ template: CORE_TEMPLATE, formHtml: '<a>', releaseUuid: 'r1' })
      expect(res.status).toBe(200)
      expect(res.body.outcome).toBe('created')
    })

    it('refuses a template payload carrying templateListItem with a 400, not a 500', async () => {
      // It is eval'd on the device, so it is refused rather than cleaned up.
      global.__rosterTestDocs = {}
      const res = await request(appWith(['can_import_roster']))
        .put('/api/v1/group-abc/roster/templates/student-registration')
        .send({ template: Object.assign({}, CORE_TEMPLATE, { templateListItem: '${x}' }) })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('TEMPLATE_LIST_ITEM_REFUSED')
    })

    it('refuses template upload to someone who may only view', async () => {
      const res = await request(appWith(['can_view_roster']))
        .put('/api/v1/group-abc/roster/templates/student-registration').send({ template: CORE_TEMPLATE })
      expect(res.status).toBe(403)
    })

    it('reports which templates a group is missing', async () => {
      ready()
      const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/templates')
      expect(res.body.templates['student-registration']).not.toBeNull()
      expect(res.body.templates['student-annex']).toBeNull()
    })

    it('asks about user-profile and not teacher-registration', async () => {
      // A teacher's identity record IS a user-profile response, and `teacher-registration` does not exist
      // in every content set -- offering it only ever produced a 404.
      ready()
      const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/templates')
      expect(Object.keys(res.body.templates)).toContain('user-profile')
      expect(Object.keys(res.body.templates)).not.toContain('teacher-registration')
    })

    it('reports the field names the form declares, so a mapping screen offers those and not a guess', async () => {
      // Forms differ per deployment. A mapping screen built from a default list offers fields the form
      // does not collect, and mapping a column into one of those writes nothing.
      ready()
      const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/templates')
      expect(res.body.templates['student-registration'].inputNames).toEqual(['student_name', 'school'])
    })

    it('dry-runs a student import', async () => {
      ready()
      const res = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/students')
        .send({ rows: [{ sourcedId: 'SIS-1', student_name: 'Amina', school: 'SKMMS265' }] })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ dryRun: true, applied: false })
      expect(res.body.report.created).toBe(1)
      expect(res.body.deliveryNote).toMatch(/reconciler/)
    })

    it('applies, then a drift check finds the undelivered core', async () => {
      ready()
      const app = appWith(['can_import_roster'])
      const applied = await request(app).post('/api/v1/group-abc/roster/students')
        .send({ rows: [{ sourcedId: 'SIS-1', student_name: 'Amina', school: 'SKMMS265' }], options: { dryRun: false } })
      expect(applied.body).toMatchObject({ applied: true, written: 1 })

      // No case names her yet, so the union is empty and the stored empty array is correct: no drift.
      global.__rosterTestCaseDefinitions = []
      const check = await request(app).get('/api/v1/group-abc/roster/checks/access-ids-drift')
      expect(check.body).toMatchObject({ ok: true, checked: 1 })
    })

    it('reports a "=" cell on its file line and writes nothing', async () => {
      ready()
      const res = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/students')
        .send({
          rows: [
            { sourcedId: 'SIS-1', student_name: 'Amina', school: 'SKMMS265', _sourceLine: 2 },
            { sourcedId: 'SIS-2', student_name: '=1+1 Zz', school: 'SKMMS265', _sourceLine: 3 }
          ],
          options: { dryRun: false }
        })
      expect(res.body).toMatchObject({ ok: false, applied: false })
      expect(res.body.report.errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'FORMULA_CELL', sourceLine: 3, field: 'student_name' })
      ]))
    })

    describe('in the background (owner, 2026-11-03: a long Apply showed a 500; "say applying and keep checking")', () => {
      /** Poll the job the way the editor does, until it is no longer running. */
      const pollJob = async (app, jobId) => {
        for (let attempt = 0; attempt < 50; attempt++) {
          const res = await request(app).get(`/api/v1/group-abc/roster/jobs/${jobId}`)
          if (res.body.status !== 'running') return res
          await new Promise(resolve => setTimeout(resolve, 5))
        }
        throw new Error('job never finished')
      }
      const row = { sourcedId: 'SIS-1', student_name: 'Amina', school: 'SKMMS265' }

      it('answers 202 with a job at once, then hands back exactly what a direct call returns', async () => {
        ready()
        const app = appWith(['can_import_roster'])
        const started = await request(app).post('/api/v1/group-abc/roster/students')
          .send({ rows: [row], options: { dryRun: false }, background: true })
        expect(started.status).toBe(202)
        expect(started.body).toMatchObject({ ok: true, status: 'running' })

        const done = await pollJob(app, started.body.jobId)
        expect(done.status).toBe(200)
        expect(done.body.status).toBe('done')
        expect(done.body.httpStatus).toBe(200)
        expect(done.body.result).toMatchObject({ applied: true, written: 1 })
      })

      it('carries a refusal through as its status and body, not as a success', async () => {
        global.__rosterTestDocs = { [SERVICE_ACCOUNT_ID]: { _id: SERVICE_ACCOUNT_ID } }
        global.__rosterTestList = null
        const app = appWith(['can_import_roster'])
        const started = await request(app).post('/api/v1/group-abc/roster/students')
          .send({ rows: [row], background: true })
        const done = await pollJob(app, started.body.jobId)
        expect(done.body.httpStatus).toBe(400)
        expect(done.body.result.code).toBe('LOCATION_LIST_MISSING')
      })

      it('answers the job only to the user who started it', async () => {
        ready()
        const started = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/students')
          .send({ rows: [row], background: true })
        global.__rosterTestUser = {
          username: 'someone-else', sitewidePermissions: [], groupPermissions: [{ groupName: 'group-abc', permissions: ['can_import_roster'] }]
        }
        const express = require('express')
        const other = express()
        require('./routes').register(other, { tangyModules: null, isEnabled: async () => true })
        const res = await request(other).get(`/api/v1/group-abc/roster/jobs/${started.body.jobId}`)
        expect(res.status).toBe(404)
        expect(res.body.code).toBe('JOB_NOT_FOUND')
      })

      it('answers a job only in the group it was started in', async () => {
        ready()
        const started = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/students')
          .send({ rows: [row], background: true })
        // The same user, allowed in both groups -- so only the job's own group check can refuse this.
        global.__rosterTestUser = {
          username: 'tester',
          sitewidePermissions: [],
          groupPermissions: ['group-abc', 'group-xyz'].map(groupName => ({ groupName, permissions: ['can_import_roster'] }))
        }
        const express = require('express')
        const both = express()
        require('./routes').register(both, { tangyModules: null, isEnabled: async () => true })

        const elsewhere = await request(both).get(`/api/v1/group-xyz/roster/jobs/${started.body.jobId}`)
        expect(elsewhere.status).toBe(404)
        expect(elsewhere.body.code).toBe('JOB_NOT_FOUND')
        // Admit case: the same caller, in the job's own group.
        expect((await pollJob(both, started.body.jobId)).body.status).toBe('done')
      })

      it('hands a finished job back again for five minutes after the first read, then forgets it', async () => {
        // Review 2026-11-06 finding 3: deleting on the first read lost the result -- first passwords
        // included -- whenever that one answer was dropped on the way back.
        const timers = jest.spyOn(global, 'setTimeout')
        try {
          ready()
          const app = appWith(['can_import_roster'])
          const started = await request(app).post('/api/v1/group-abc/roster/students')
            .send({ rows: [row], background: true })
          const jobUrl = `/api/v1/group-abc/roster/jobs/${started.body.jobId}`
          const first = await pollJob(app, started.body.jobId)
          expect(first.body.status).toBe('done')

          const again = await request(app).get(jobUrl)
          expect(again.status).toBe(200)
          expect(again.body).toEqual(first.body)

          const grace = timers.mock.calls.filter(([, ms]) => ms === 5 * 60 * 1000)
          expect(grace).toHaveLength(1)   // armed by the first read only, not by every read
          grace[0][0]()
          expect((await request(app).get(jobUrl)).status).toBe(404)
        } finally {
          timers.mockRestore()
        }
      })

      it('wraps the teacher and class imports too', async () => {
        for (const entity of ['teachers', 'classes']) {
          const app = appWith(['can_import_roster', 'can_access_device_users'])
          const res = await request(app).post(`/api/v1/group-abc/roster/${entity}`)
            .send({ rows: [], options: { year: '2026' }, background: true })
          expect(res.status).toBe(202)
          await pollJob(app, res.body.jobId)   // finished, so it does not hold the group for the next test
        }
      })

      // Owner, 2026-11-09: the import permission alone is enough to import teachers and coaches, logins
      // included -- "we create accounts with this permission". can_access_device_users is no longer required.
      it('ADMIT: the teacher import needs only can_import_roster', async () => {
        const app = appWith(['can_import_roster'])
        const res = await request(app).post('/api/v1/group-abc/roster/teachers')
          .send({ rows: [], options: { year: '2026' }, background: true })
        expect(res.status).toBe(202)
        await pollJob(app, res.body.jobId)
      })

      it('refuses the teacher import to a caller who can only view the roster', async () => {
        const res = await request(appWith(['can_view_roster'])).post('/api/v1/group-abc/roster/teachers')
          .send({ rows: [], options: { year: '2026' }, background: true })
        expect(res.status).toBe(403)
      })

      describe('one import per group at a time (owner, 2026-11-06)', () => {
        let release
        beforeEach(() => { global.__rosterTestGate = new Promise(resolve => { release = resolve }) })
        afterEach(() => { release(); delete global.__rosterTestGate })

        it('refuses a second import into the group while one is running, and admits it once that one is done', async () => {
          ready()
          const app = appWith(['can_import_roster', 'can_access_device_users'])
          const first = await request(app).post('/api/v1/group-abc/roster/students').send({ rows: [row], background: true })
          expect(first.status).toBe(202)

          for (const [entity, body] of [
            ['teachers', { rows: [], options: { year: '2026' }, background: true }],
            ['students', { rows: [row] }]   // a direct call too: it races the same documents
          ]) {
            const second = await request(app).post(`/api/v1/group-abc/roster/${entity}`).send(body)
            expect(second.status).toBe(409)
            expect(second.body.code).toBe('IMPORT_RUNNING')
          }

          release()
          expect((await pollJob(app, first.body.jobId)).body.status).toBe('done')
          const after = await request(app).post('/api/v1/group-abc/roster/students').send({ rows: [row], background: true })
          expect(after.status).toBe(202)
          await pollJob(app, after.body.jobId)
        })

        it('times a stuck import out after 30 minutes, so it stops holding the group', async () => {
          const timers = jest.spyOn(global, 'setTimeout')
          try {
            ready()
            const app = appWith(['can_import_roster'])
            const stuck = await request(app).post('/api/v1/group-abc/roster/students').send({ rows: [row], background: true })

            const limit = timers.mock.calls.filter(([, ms]) => ms === 30 * 60 * 1000)
            expect(limit).toHaveLength(1)
            limit[0][0]()

            const done = await request(app).get(`/api/v1/group-abc/roster/jobs/${stuck.body.jobId}`)
            expect(done.body).toMatchObject({ status: 'done', httpStatus: 504, result: { code: 'IMPORT_TIMED_OUT' } })
            release()
            const next = await request(app).post('/api/v1/group-abc/roster/students').send({ rows: [row], background: true })
            expect(next.status).toBe(202)
            await pollJob(app, next.body.jobId)
          } finally {
            timers.mockRestore()
          }
        })
      })
    })

    it('refuses a student import without a location list', async () => {
      global.__rosterTestDocs = { [SERVICE_ACCOUNT_ID]: { _id: SERVICE_ACCOUNT_ID } }
      global.__rosterTestList = null
      const res = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/students')
        .send({ rows: [{ sourcedId: 'SIS-1' }] })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('LOCATION_LIST_MISSING')
    })

    it('returns 400, not 500, when no template is stored', async () => {
      global.__rosterTestDocs = { [SERVICE_ACCOUNT_ID]: { _id: SERVICE_ACCOUNT_ID } }
      global.__rosterTestList = { locationsLevels: ['School'], locations: {} }
      const res = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/students')
        .send({ rows: [{ sourcedId: 'SIS-1', student_name: 'A' }] })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('TEMPLATE_MISSING')
    })

    it('refuses a student import to someone who may only view', async () => {
      const res = await request(appWith(['can_view_roster'])).post('/api/v1/group-abc/roster/students').send({ rows: [] })
      expect(res.status).toBe(403)
    })
  })

  it('reports ACCESS_IDS_DRIFT, and never writes doing so', async () => {
    global.__rosterTestDocs = {
      's1': { _id: 's1', rosterStudentCore: true },
      'c1': {
        _id: 'c1', type: 'case', caseDefinitionId: 'class-group',
        participants: [
          { id: 'p1', caseRoleId: 'student', data: { studentId: 's1' } },
          { id: 'p2', caseRoleId: 'teacher', data: { userId: 't1' } }
        ]
      }
    }
    global.__rosterTestCaseDefinitions = [{ id: 'class-group', caseRoles: [{ id: 'teacher', access: 'edit' }] }]
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/checks/access-ids-drift')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ code: 'ACCESS_IDS_DRIFT', severity: 'blocking', ok: false, count: 1 })
    expect(global.__rosterTestDocs.s1.accessUserIds).toBeUndefined()
  })

  it('refuses the drift check to someone with no roster permission', async () => {
    const res = await request(appWith(['can_access_dashboard'])).get('/api/v1/group-abc/roster/checks/access-ids-drift')
    expect(res.status).toBe(403)
  })

  it('reconciles as a dry run by default, and warns when a revocation will not reach a device', async () => {
    global.__rosterTestDocs = { 's1': { _id: 's1', rosterStudentCore: true, accessUserIds: ['gone'] } }
    global.__rosterTestCaseDefinitions = []
    const res = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/reconcile-access').send({})
    expect(res.body).toMatchObject({ dryRun: true, written: 0 })
    expect(res.body.drifted[0]).toMatchObject({ extra: ['gone'] })
    expect(res.body.revocationNote).toMatch(/purge nonce/)
    expect(global.__rosterTestDocs.s1.accessUserIds).toEqual(['gone'])
  })

  it('refuses the reconcile to someone who may only view', async () => {
    const res = await request(appWith(['can_view_roster'])).post('/api/v1/group-abc/roster/reconcile-access')
    expect(res.status).toBe(403)
  })

  it('refuses the service account install to someone who may only view', async () => {
    // It creates the document whose id becomes the provenance of every imported record.
    const res = await request(appWith(['can_view_roster'])).post('/api/v1/group-abc/roster/service-account')
    expect(res.status).toBe(403)
  })

  // The add-on's level picker used to be a hardcoded ['Region','District','School'], which omits
  // Zanzibar's Shehia entirely. The levels have to come from the group, so /status reports them.
  it('reports the group\'s real location levels, not a default', async () => {
    global.__rosterTestList = { locationsLevels: ['Region', 'District', 'Shehia', 'School'], locations: {} }
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
    expect(res.status).toBe(200)
    expect(res.body.levels).toEqual(['Region', 'District', 'Shehia', 'School'])
    expect(res.body.listExists).toBe(true)
  })

  it('says a group has no list yet, and offers no default levels', async () => {
    global.__rosterTestList = null
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
    expect(res.body.levels).toEqual([])
    expect(res.body.listExists).toBe(false)
    expect(res.body).not.toHaveProperty('defaultLevels')
  })

  it('still reports reachability when the location list cannot be read', async () => {
    global.__rosterTestListError = 'EACCES: permission denied'
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, levels: [], listExists: false })
  })

  describe('period close locks the TEACHER (owner, 2026-11-03: "lock a user must have the same meaning everywhere")', () => {
    const seedPeriod = () => {
      global.__rosterTestDocs = {
        c1: { _id: 'c1', rosterClass: true, schoolYear: '2099', term: '9', teacherProfileIds: ['leaver'] },
        c2: { _id: 'c2', rosterClass: true, schoolYear: '2099', term: '9', teacherProfileIds: ['stays'] },
        c3: { _id: 'c3', rosterClass: true, schoolYear: '2099', term: '10', teacherProfileIds: ['stays'] }
      }
      global.__rosterTestTrust = { leaver: 'trusted', stays: 'trusted' }
    }
    afterEach(() => { delete global.__rosterTestTrust })

    it('writes the per-user locked state for a teacher wholly inside the period, and spares one who is not', async () => {
      seedPeriod()
      const res = await request(appWith(['can_import_roster']))
        .post('/api/v1/group-abc/roster/periods/2099-9/close').send({ dryRun: false })
      expect(res.status).toBe(200)
      expect(res.body.lockedUsers).toEqual(['leaver'])
      expect(res.body.sparedUsers).toEqual(['stays'])
      expect(global.__rosterTestTrust).toEqual({ leaver: 'locked', stays: 'trusted' })
    })

    it('never downgrades a blocked teacher to locked', async () => {
      seedPeriod()
      global.__rosterTestTrust.leaver = 'blocked'
      const res = await request(appWith(['can_import_roster']))
        .post('/api/v1/group-abc/roster/periods/2099-9/close').send({ dryRun: false })
      expect(res.body.alreadyLocked).toEqual(['leaver'])
      expect(global.__rosterTestTrust.leaver).toBe('blocked')
    })

    it('reopen unlocks the teacher the close locked (owner, 2026-11-03)', async () => {
      seedPeriod()
      const app = appWith(['can_import_roster'])
      await request(app).post('/api/v1/group-abc/roster/periods/2099-9/close').send({ dryRun: false })
      const res = await request(app).post('/api/v1/group-abc/roster/periods/2099-9/reopen').send({})
      expect(res.status).toBe(200)
      expect(res.body.unlockedUsers).toEqual(['leaver'])
      expect(global.__rosterTestTrust).toEqual({ leaver: 'trusted', stays: 'trusted' })
    })

    it('reopen restores the state the close found: an unconfirmed teacher comes back unconfirmed, not trusted', async () => {
      seedPeriod()
      global.__rosterTestTrust.leaver = 'unconfirmed'
      const app = appWith(['can_import_roster'])
      await request(app).post('/api/v1/group-abc/roster/periods/2099-9/close').send({ dryRun: false })
      expect(global.__rosterTestTrust.leaver).toBe('locked')
      await request(app).post('/api/v1/group-abc/roster/periods/2099-9/reopen').send({})
      expect(global.__rosterTestTrust.leaver).toBe('unconfirmed')
    })

    it('reopen leaves a teacher the close did not lock as she is: blocked stays blocked', async () => {
      seedPeriod()
      global.__rosterTestTrust.leaver = 'blocked'
      const app = appWith(['can_import_roster'])
      await request(app).post('/api/v1/group-abc/roster/periods/2099-9/close').send({ dryRun: false })
      const res = await request(app).post('/api/v1/group-abc/roster/periods/2099-9/reopen').send({})
      expect(res.body.unlockedUsers).toEqual([])
      expect(global.__rosterTestTrust.leaver).toBe('blocked')
    })

    it('reopen does not unlock a teacher who was blocked after the close', async () => {
      seedPeriod()
      const app = appWith(['can_import_roster'])
      await request(app).post('/api/v1/group-abc/roster/periods/2099-9/close').send({ dryRun: false })
      global.__rosterTestTrust.leaver = 'blocked'
      const res = await request(app).post('/api/v1/group-abc/roster/periods/2099-9/reopen').send({})
      expect(res.body.unlockedUsers).toEqual([])
      expect(res.body.notUnlocked).toEqual(['leaver'])
      expect(global.__rosterTestTrust.leaver).toBe('blocked')
    })

    it('no longer offers a finalize step', async () => {
      seedPeriod()
      const res = await request(appWith(['can_import_roster']))
        .post('/api/v1/group-abc/roster/periods/2099-9/close/finalize').send({})
      expect(res.status).toBe(404)
    })
  })

  describe('New Year options on the Classes import', () => {
    it('refuses newYear without the New Year placement policy', async () => {
      const res = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/classes')
        .send({ rows: [], options: { year: '2026', placedPolicy: 'move', newYear: { archive: 'schools' } } })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('NEW_YEAR_NEEDS_NEWYEAR_POLICY')
    })

    it('refuses an archive choice it does not know, before anything is written', async () => {
      const res = await request(appWith(['can_import_roster'])).post('/api/v1/group-abc/roster/classes')
        .send({ rows: [], options: { year: '2026', placedPolicy: 'newyear', newYear: { archive: 'everything' } } })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('NEW_YEAR_ARCHIVE_UNKNOWN')
    })
  })

  describe('/api/v1 -- the versioned path an integration builds against (owner, 2026-11-02)', () => {
    it('serves the same routes under /api/v1/:group/roster', async () => {
      global.__rosterTestList = { locationsLevels: ['Region', 'School'], locations: {} }
      const v1 = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
      expect(v1.status).toBe(200)
      expect(v1.body.levels).toEqual(['Region', 'School'])
    })

    // Owner, 2026-11-13: v1 is the ONLY roster API. The unversioned mount is gone, not aliased.
    it('no longer serves the unversioned /api/:group/roster path', async () => {
      const plain = await request(appWith(['can_view_roster'])).get('/api/group-abc/roster/status')
      expect(plain.status).toBe(404)
    })

    it('keeps every gate: a write permission is still required to import under v1', async () => {
      const res = await request(appWith(['can_view_roster'])).post('/api/v1/group-abc/roster/service-account')
      expect(res.status).toBe(403)
    })
  })

  it('passes the :group mount param through to the handlers', async () => {
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
    expect(res.status).toBe(200)
    expect(res.body.group).toBe('group-abc')
  })

  it('reports the module and schema version, so a caller can detect the module is absent', async () => {
    const res = await request(appWith(['can_view_roster'])).get('/api/v1/group-abc/roster/status')
    expect(res.body).toMatchObject({ ok: true, module: 'roster', rosterSchemaVersion: SCHEMA_VERSION })
  })

  it('refuses a reader with no roster permission at all', async () => {
    const res = await request(appWith(['can_access_dashboard'])).get('/api/v1/group-abc/roster/status')
    expect(res.status).toBe(403)
  })

  it('refuses an importer who may only view', async () => {
    const res = await request(appWith(['can_view_roster']))
      .post('/api/v1/group-abc/roster/schools').send({ rows: [] })
    expect(res.status).toBe(403)
  })

  it('refuses the write guard to someone who may only view', async () => {
    const res = await request(appWith(['can_view_roster'])).post('/api/v1/group-abc/roster/guard')
    expect(res.status).toBe(403)
  })

  it('lets can_import_roster through to the importer, and it implies read', async () => {
    global.__rosterTestList = { locationsLevels: ['School'], locations: {} }
    const app = appWith(['can_import_roster'])
    expect((await request(app).get('/api/v1/group-abc/roster/status')).status).toBe(200)
    const res = await request(app).post('/api/v1/group-abc/roster/schools').send({ rows: [] })
    expect(res.status).toBe(200)
    expect(res.body.dryRun).toBe(true)
  })

  it('refuses permissions granted on a DIFFERENT group', async () => {
    global.__rosterTestUser = {
      username: 'tester',
      sitewidePermissions: [],
      groupPermissions: [{ groupName: 'group-other', permissions: ['can_import_roster'] }]
    }
    const app = express()
    require('./routes').register(app, { tangyModules: null, isEnabled: async () => true })
    const res = await request(app).get('/api/v1/group-abc/roster/status')
    expect(res.status).toBe(403)
  })
})

describe('the declared permissions exist in the canonical list', () => {
  it('is grantable through the editor role UI, or nobody but user1 can ever import', () => {
    const { permissionsList } = require('../../permissions-list.js')
    expect(permissionsList.groupPermissions).toContain('can_view_roster')
    expect(permissionsList.groupPermissions).toContain('can_import_roster')
  })
})

/**
 * The configured superuser, per config.sh's T_USER1 -- never the literal string 'user1'.
 * Its token carries full permissions only for the group it was minted for, so other groups refuse it via permitOnGroupIfAll.
 */
describe('superuser bypass', () => {
  const express = require('express')
  const request = require('supertest')

  const original = process.env.T_USER1
  afterEach(() => {
    if (original === undefined) delete process.env.T_USER1
    else process.env.T_USER1 = original
    delete global.__rosterTestUser
    delete global.__rosterTestList
  })

  const appAs = (name, permissions = []) => {
    global.__rosterTestUser = {
      name,
      username: name,
      sitewidePermissions: [],
      groupPermissions: [{ groupName: 'group-other', permissions }]
    }
    const app = express()
    require('./routes').register(app, { tangyModules: null, isEnabled: async () => true })
    return app
  }

  it('lets the configured superuser import with no roster permission on this group', async () => {
    process.env.T_USER1 = 'siteadmin'
    global.__rosterTestList = { locationsLevels: ['School'], locations: {} }
    const res = await request(appAs('siteadmin')).post('/api/v1/group-abc/roster/schools').send({ rows: [] })
    expect(res.status).toBe(200)
  })

  it('lets the configured superuser read', async () => {
    process.env.T_USER1 = 'siteadmin'
    const res = await request(appAs('siteadmin')).get('/api/v1/group-abc/roster/status')
    expect(res.status).toBe(200)
  })

  it('does NOT admit an ordinary account named user1 when the superuser is named otherwise', async () => {
    process.env.T_USER1 = 'siteadmin'
    const res = await request(appAs('user1')).post('/api/v1/group-abc/roster/schools').send({ rows: [] })
    expect(res.status).toBe(403)
  })

  it('still refuses an ordinary user when T_USER1 is unset, rather than letting everyone through', async () => {
    delete process.env.T_USER1
    const res = await request(appAs('somebody')).post('/api/v1/group-abc/roster/schools').send({ rows: [] })
    expect(res.status).toBe(403)
  })
})

/**
 * The mount order, asserted on the middleware chain: the throttle must run BEFORE `express.json` (or refused requests
 * still pay for body parsing) and AFTER `isAuthenticated` (its bucket is keyed on the user, not the IP).
 */
describe('the roster mount chain', () => {
  it('authenticates, then throttles, then parses the body', () => {
    const uses = []
    const app = { use: (...args) => uses.push(args) }
    require('./routes').register(app, { tangyModules: null, isEnabled: async () => true })

    // v1 is the only mount (owner, 2026-11-13).
    expect(uses.map(args => args[0])).not.toContain('/api/:group/roster')
    const mount = uses.find(args => args[0] === '/api/v1/:group/roster')
    expect(mount).toBeDefined()
    const names = mount.slice(1).map(fn => fn.name)

    expect(names).toContain('throttle')
    // `express.json()` names its middleware `jsonParser`; the router is the last entry.
    expect(names.indexOf('throttle')).toBeGreaterThan(0)
    expect(names.indexOf('throttle')).toBeLessThan(names.indexOf('jsonParser'))
  })
})

/**
 * Finding D (duplication review, 2026-11-13): a roster 500 answered with the raw `error.message` --
 * file paths, CouchDB reasons, library text -- to whoever called. A 500 now says only that it failed
 * and keeps its `code`; the detail goes to the server log. A 400 still explains itself.
 */
describe('a 500 does not echo the error text', () => {
  const express = require('express')
  const request = require('supertest')
  const SECRET = '/tangerine/client/content/groups/group-abc/class-curriculum-list.json: EACCES'

  afterEach(() => {
    delete global.__rosterTestUser
    delete global.__rosterTestListError
  })

  it('GET /curriculum: code kept, message generic', async () => {
    global.__rosterTestUser = { username: 'tester', sitewidePermissions: [], groupPermissions: [{ groupName: 'group-abc', permissions: ['can_view_roster'] }] }
    global.__rosterTestListError = SECRET
    const app = express()
    require('./routes').register(app, { tangyModules: null, isEnabled: async () => true })
    const res = await request(app).get('/api/v1/group-abc/roster/curriculum')

    expect(res.status).toBe(500)
    expect(res.body).toMatchObject({ ok: false, code: 'CURRICULUM_READ_FAILED' })
    expect(typeof res.body.message).toBe('string')
    expect(JSON.stringify(res.body)).not.toContain('EACCES')
    expect(JSON.stringify(res.body)).not.toContain('/tangerine/')
  })

  it('no 500 in routes.js sends error.message', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, 'routes.js'), 'utf8')
    const sends = src.match(/status\(500\)\.send\(\{[^}]*\}\)|finish\(500,\s*\{[^}]*\}\)/g) || []
    expect(sends.length).toBeGreaterThan(20)
    expect(sends.filter(s => /error\.message/.test(s))).toEqual([])
  })
})

// POST /schools reads, merges and writes the geo list. The read must sit inside the same per-list queue as
// the write, or two imports that read before either writes lose one import's rows. The queue's own refusals
// (BUSY: never started; TIMEOUT: started, still running) are not server faults and say so.
describe('POST /schools runs on the per-list queue', () => {
  const express = require('express')
  const request = require('supertest')
  const { withListLock } = require('./services/location-store')
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const body = { rosterSchemaVersion: '1.0', entity: 'org', rows: [], options: { dryRun: true } }

  const app = () => {
    global.__rosterTestUser = {
      username: 'tester',
      sitewidePermissions: [],
      groupPermissions: [{ groupName: 'group-abc', permissions: ['can_import_roster'] }]
    }
    const a = express()
    require('./routes').register(a, { tangyModules: null, isEnabled: async () => true })
    return a
  }

  afterEach(() => {
    delete global.__rosterTestUser
    delete global.__rosterTestList
    delete global.__rosterTestListError
  })

  it('does not read the list while another change to it is running', async () => {
    global.__rosterTestList = { locationsLevels: ['region', 'district', 'school'], locations: {} }
    let release
    const held = withListLock('group-abc', undefined, () => new Promise(resolve => { release = resolve }))
    const pending = request(app()).post('/api/v1/group-abc/roster/schools').send(body).then(res => res)
    expect(await Promise.race([pending.then(() => 'answered'), sleep(300).then(() => 'waiting')])).toBe('waiting')
    release()
    await held
    expect((await pending).status).toBe(200)
  })

  it.each([
    [503, 'BUSY', 'Another change is still being saved. Nothing was changed; try again in a moment.'],
    [504, 'TIMEOUT', 'Saving is taking too long and may not have finished. Check, then try again.']
  ])('answers the queue\'s %i %s as itself, not as a 500', async (status, code, message) => {
    global.__rosterTestListError = Object.assign(new Error(message), { status, code })
    const res = await request(app()).post('/api/v1/group-abc/roster/schools').send(body)
    expect(res.status).toBe(status)
    expect(res.body).toMatchObject({ ok: false, code, message })
  })

  describe('levels come only from the group\'s location list', () => {
    const row = { sourcedId: 'R1', status: 'active', name: 'North', type: 'region' }
    const apply = { rosterSchemaVersion: '1.0', entity: 'org', rows: [row], options: { dryRun: false } }
    beforeEach(() => { global.__rosterTestWrites = [] })
    afterEach(() => { delete global.__rosterTestWrites })

    it.each([
      ['has no location list', null],
      ['has a list with no levels', { locationsLevels: [], locations: {} }]
    ])('refuses a group that %s, and writes nothing', async (_, list) => {
      global.__rosterTestList = list
      const res = await request(app()).post('/api/v1/group-abc/roster/schools').send(apply)
      expect(res.status).toBe(400)
      expect(res.body).toEqual({
        ok: false,
        code: 'NO_LOCATION_LEVELS',
        message: "This group's location list has no levels. Add them in Configure → Location Lists first."
      })
      expect(global.__rosterTestWrites).toEqual([])
    })

    it('imports into a list that has levels', async () => {
      global.__rosterTestList = { locationsLevels: ['region', 'school'], locations: {} }
      const res = await request(app()).post('/api/v1/group-abc/roster/schools').send(apply)
      expect(res.status).toBe(200)
      expect(res.body.applied).toBe(true)
      expect(global.__rosterTestWrites).toHaveLength(1)
    })
  })

  // Admit side of the mapping: any other failure is still a generic 500.
  it('keeps any other failure a 500', async () => {
    global.__rosterTestListError = 'EACCES: permission denied, open /tangerine/x'
    const res = await request(app()).post('/api/v1/group-abc/roster/schools').send(body)
    expect(res.status).toBe(500)
    expect(res.body.code).toBe('MERGE_FAILED')
  })
})
