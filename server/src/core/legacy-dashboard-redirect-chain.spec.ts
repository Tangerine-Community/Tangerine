/**
 * Run-5 #6, end to end in one process: an EXISTING group's dashboard copy still calls the old
 * /app/:groupId/responsesByMonthAndFormId/:keys URL with the session cookie (XMLHttpRequest, withCredentials).
 * The old URL redirects (308) to /group-dashboard/byMonthAndFormId, and the browser follows it with the same
 * cookie. A NEW group's seed calls the new URL directly. Both must end at the same gate and the same body
 * (the raw view result; the dashboard reads `.rows`).
 *
 * The Express redirect chain is taken from express-app.js (static check below), the Nest gate from the real
 * CoreModule.configure(). Express routes are registered on the Nest instance before init, as main.ts does.
 * Same for the CSV value link (/app/:groupId/response-variable-value), which old exported CSVs carry.
 */
import * as fs from 'fs'
import * as path from 'path'
import { Test } from '@nestjs/testing'
import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common'
import { CoreModule } from './core.module'
import { GroupResponsesController } from './group-responses/group-responses.controller'
import { GroupDashboardController } from './group-responses/group-dashboard.controller'
import { GroupResponsesService } from '../shared/services/group-responses/group-responses.service'

const request = require('supertest')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated')
const { belongsToGroup } = require('../middleware/permitted')
const redirects = require('../routes/legacy-response-redirects.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-eclipse'
const KEYS = 'form-1_2026_11'
const OLD_DASHBOARD = `/app/${GROUP}/responsesByMonthAndFormId/${KEYS}`
// Dashboards shipped 2020-05..2021-10 fetch()ed the /api spelling (with the cookie: same-origin default).
const OLD_API_DASHBOARD = `/api/${GROUP}/responsesByMonthAndFormId/${KEYS}`
const NEW_DASHBOARD = `/group-dashboard/byMonthAndFormId/${GROUP}/${KEYS}`
const OLD_VALUE = `/app/${GROUP}/response-variable-value/r1/name`
const VIEW = { total_rows: 1, offset: 0, rows: [{ id: 'r1', key: KEYS, value: 1, doc: { _id: 'r1', form: { id: 'form-1' } } }] }

const sessionFor = (username, groupName, permissions) => createLoginJWT({
  username,
  permissions: { sitewidePermissions: [], memberships: [groupName], groupPermissions: [{ groupName, permissions }] },
})
const dashboardMember = sessionFor('dana', GROUP, ['can_access_dashboard'])
const dataMember = sessionFor('salma', GROUP, ['can_access_data'])
const plainMember = sessionFor('pat', GROUP, ['can_access_forms'])
const stranger = sessionFor('mallory', OTHER, ['can_access_data', 'can_access_dashboard'])

const service = {
  byMonthAndFormId: jest.fn().mockResolvedValue(VIEW),
  variableValue: jest.fn().mockResolvedValue({ type: 'text/plain', body: 'Amina' }),
}

function gatesFromCoreModule () {
  const chains = new Map()
  const consumer: any = {
    apply: (...mw) => ({ forRoutes: (...targets) => { targets.forEach(t => chains.set(t, mw)); return consumer }, exclude () { return this } }),
  }
  new CoreModule().configure(consumer)
  return chains
}
const gates = gatesFromCoreModule()

@Module({
  controllers: [GroupResponsesController, GroupDashboardController],
  providers: [{ provide: GroupResponsesService, useValue: service }],
})
class TestModule implements NestModule {
  configure (consumer: MiddlewareConsumer) {
    for (const controller of [GroupResponsesController, GroupDashboardController]) {
      consumer.apply(...gates.get(controller)).forRoutes(controller)
    }
  }
}

let app
let http
beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [TestModule] }).compile()
  app = moduleRef.createNestApplication()
  const express = app.getHttpAdapter().getInstance()
  express.use(require('cookie-parser')())
  // The three lines express-app.js mounts (asserted below).
  express.get('/app/:groupId/response-variable-value/:responseId/:variableName', isAuthenticated, belongsToGroup, redirects.variableValue)
  express.get('/app/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', isAuthenticated, belongsToGroup, redirects.byMonthAndFormId)
  express.get('/api/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', isAuthenticated, belongsToGroup, redirects.byMonthAndFormId)
  await app.init()
  http = app.getHttpServer()
})
afterAll(async () => { if (app) await app.close() })
beforeEach(() => Object.values(service).forEach((f: any) => f.mockClear()))

// What a same-origin XMLHttpRequest from the dashboard page sends: the cookie and fetch metadata, no Origin on GET.
const xhr = (url, session, { follow = true, fetchSite = 'same-origin' } = {}) => {
  let r = request(http).get(url).set('Cookie', `Authorization=${session}`)
  if (fetchSite) r = r.set('Sec-Fetch-Site', fetchSite)
  return follow ? r.redirects(1) : r
}

describe('express-app.js mounts the redirect chain this spec exercises', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
  it.each([
    "app.get('/app/:groupId/response-variable-value/:responseId/:variableName', isAuthenticated, belongsToGroup, legacyResponseRedirects.variableValue)",
    "app.get('/app/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', isAuthenticated, belongsToGroup, legacyResponseRedirects.byMonthAndFormId)",
    "app.get('/api/:groupId/responsesByMonthAndFormId/:keys{/:limit}{/:skip}', isAuthenticated, belongsToGroup, legacyResponseRedirects.byMonthAndFormId)",
  ])('%s', (line) => { expect(src).toContain(line) })
})

describe('existing group dashboard (old URL) and new group seed (new URL) end at the same gate', () => {
  it.each([['dashboard member', dashboardMember], ['data member', dataMember]])('old URL: a %s gets the rows through the redirect', async (_n, session) => {
    const res = await xhr(OLD_DASHBOARD, session)
    expect(res.status).toBe(200)
    expect(res.body.rows).toEqual(VIEW.rows)
    expect(service.byMonthAndFormId).toHaveBeenCalledWith(GROUP, KEYS, undefined, undefined)
  })

  it.each([['dashboard member', dashboardMember], ['data member', dataMember]])('new URL: a %s gets the same body', async (_n, session) => {
    const res = await xhr(NEW_DASHBOARD, session)
    expect(res.status).toBe(200)
    expect(res.body).toEqual(VIEW)
  })

  it('the redirect is a 308 to the new URL and reads nothing itself', async () => {
    const res = await xhr(OLD_DASHBOARD, dashboardMember, { follow: false })
    expect(res.status).toBe(308)
    expect(res.headers.location).toBe(NEW_DASHBOARD)
    expect(service.byMonthAndFormId).not.toHaveBeenCalled()
  })

  it('limit and skip from an old URL arrive as numbers-as-strings at the service', async () => {
    const res = await xhr(`${OLD_DASHBOARD}/10/20`, dashboardMember)
    expect(res.status).toBe(200)
    expect(service.byMonthAndFormId).toHaveBeenCalledWith(GROUP, KEYS, '10', '20')
  })

  it('a member without either permission passes the redirect and is refused by the gate behind it', async () => {
    expect((await xhr(OLD_DASHBOARD, plainMember, { follow: false })).status).toBe(308)
    expect((await xhr(OLD_DASHBOARD, plainMember)).status).toBe(403)
    expect((await xhr(NEW_DASHBOARD, plainMember)).status).toBe(403)
    expect(service.byMonthAndFormId).not.toHaveBeenCalled()
  })

  it('another group\'s member is refused at the redirect already', async () => {
    expect((await xhr(OLD_DASHBOARD, stranger, { follow: false })).status).toBe(403)
    expect((await xhr(NEW_DASHBOARD, stranger)).status).toBe(403)
    expect(service.byMonthAndFormId).not.toHaveBeenCalled()
  })

  it('no session: 401 on both URLs', async () => {
    expect((await request(http).get(OLD_DASHBOARD)).status).toBe(401)
    expect((await request(http).get(NEW_DASHBOARD)).status).toBe(401)
  })

  it('a cross-site page cannot spend the cookie on either URL (#13)', async () => {
    expect((await xhr(OLD_DASHBOARD, dashboardMember, { follow: false, fetchSite: 'cross-site' })).status).toBe(403)
    expect((await xhr(NEW_DASHBOARD, dashboardMember, { fetchSite: 'cross-site' })).status).toBe(403)
  })

  it('an old browser without fetch metadata still loads the dashboard (#13 GET fallback)', async () => {
    const res = await xhr(OLD_DASHBOARD, dashboardMember, { fetchSite: null })
    expect(res.status).toBe(200)
    expect(res.body.rows).toEqual(VIEW.rows)
  })
})

describe('2020-05..2021-10 dashboard (/api spelling): same redirect, same gate', () => {
  it.each([['dashboard member', dashboardMember], ['data member', dataMember]])('a %s gets the rows through the redirect', async (_n, session) => {
    const res = await xhr(OLD_API_DASHBOARD, session)
    expect(res.status).toBe(200)
    expect(res.body.rows).toEqual(VIEW.rows)
    expect(service.byMonthAndFormId).toHaveBeenCalledWith(GROUP, KEYS, undefined, undefined)
  })

  it('is a 308 to the new URL', async () => {
    const res = await xhr(OLD_API_DASHBOARD, dashboardMember, { follow: false })
    expect(res.status).toBe(308)
    expect(res.headers.location).toBe(NEW_DASHBOARD)
  })

  it('a plain member passes the redirect and is refused by the gate behind it', async () => {
    expect((await xhr(OLD_API_DASHBOARD, plainMember)).status).toBe(403)
    expect(service.byMonthAndFormId).not.toHaveBeenCalled()
  })

  it('a member of another group is refused at the redirect; no session is 401', async () => {
    expect((await xhr(OLD_API_DASHBOARD, stranger, { follow: false })).status).toBe(403)
    expect((await request(http).get(OLD_API_DASHBOARD)).status).toBe(401)
  })

  it('a cross-site page cannot spend the cookie (#13)', async () => {
    expect((await xhr(OLD_API_DASHBOARD, dashboardMember, { follow: false, fetchSite: 'cross-site' })).status).toBe(403)
  })
})

describe('old CSV value link: redirect then can_access_data', () => {
  it('a data member follows the link to the value, served as text/plain', async () => {
    const res = await xhr(OLD_VALUE, dataMember)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/^text\/plain/)
    expect(res.text).toBe('Amina')
  })

  it('a dashboard-only member passes the redirect and is refused by the data gate', async () => {
    expect((await xhr(OLD_VALUE, dashboardMember)).status).toBe(403)
    expect(service.variableValue).not.toHaveBeenCalled()
  })
})
