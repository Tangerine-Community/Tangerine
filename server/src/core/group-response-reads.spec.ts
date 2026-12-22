/**
 * Run-5 #6: every read of a group's form responses lives in ONE place -- GroupResponsesService behind the
 * Nest controllers -- with ONE gate per job, taken from core.module.ts itself (not a copy of it):
 *   - responses, by form, one value: can_access_data
 *   - by month and form (the dashboard): can_access_data OR can_access_dashboard
 * The old Express routes read the same data behind membership only (belongsToGroup).
 */
import { Test } from '@nestjs/testing'
import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common'
import { CoreModule } from './core.module'
import { GroupResponsesController } from './group-responses/group-responses.controller'
import { GroupDashboardController } from './group-responses/group-dashboard.controller'
import { GroupResponsesService } from '../shared/services/group-responses/group-responses.service'

const request = require('supertest')
const { createLoginJWT } = require('../auth-utils')

const GROUP = 'group-sunrise'
const OTHER = 'group-eclipse'
const tokenWith = (username, groupName, permissions) => createLoginJWT({
  username,
  permissions: { sitewidePermissions: [], memberships: [groupName], groupPermissions: [{ groupName, permissions }] }
})
const dataMember = tokenWith('salma', GROUP, ['can_access_data'])
const dashboardMember = tokenWith('dana', GROUP, ['can_access_dashboard'])
const plainMember = tokenWith('pat', GROUP, ['can_access_forms'])
const dataStranger = tokenWith('mallory', OTHER, ['can_access_data'])

/** The middleware chains core.module.ts applies, per controller, recorded from its real configure(). */
function gatesFromCoreModule () {
  const chains = new Map()
  const consumer: any = {
    apply: (...mw) => ({ forRoutes: (...targets) => { targets.forEach(t => chains.set(t, mw)); return consumer }, exclude () { return this } }),
  }
  new CoreModule().configure(consumer)
  return chains
}
const gates = gatesFromCoreModule()

const service = {
  responses: jest.fn().mockResolvedValue([{ _id: 'r1' }]),
  byFormId: jest.fn().mockResolvedValue([{ _id: 'r1' }]),
  byMonthAndFormId: jest.fn().mockResolvedValue({ rows: [] }),
  read: jest.fn().mockResolvedValue({ _id: 'r1' }),
  readRev: jest.fn().mockResolvedValue({ _id: 'r1' }),
  variableValue: jest.fn().mockResolvedValue({ type: 'text/plain', body: 'hello' }),
  update: jest.fn().mockResolvedValue({ _id: 'r1' }),
  create: jest.fn().mockResolvedValue({ _id: 'r1' }),
  find: jest.fn().mockResolvedValue([]),
  search: jest.fn().mockResolvedValue([]),
  index: jest.fn().mockResolvedValue(undefined),
}

@Module({
  controllers: [GroupResponsesController, GroupDashboardController],
  providers: [{ provide: GroupResponsesService, useValue: service }],
})
class TestModule implements NestModule {
  configure (consumer: MiddlewareConsumer) {
    for (const controller of [GroupResponsesController, GroupDashboardController]) {
      const chain = gates.get(controller)
      if (chain) consumer.apply(...chain).forRoutes(controller)
    }
  }
}

let app
let http
beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [TestModule] }).compile()
  app = moduleRef.createNestApplication()
  app.use(require('cookie-parser')())
  await app.init()
  http = app.getHttpServer()
})
afterAll(async () => { if (app) await app.close() })
beforeEach(() => Object.values(service).forEach((f: any) => f.mockClear()))

const DATA_ROUTES = [
  { name: 'responses list', url: `/group-responses/responses/${GROUP}?limit=10&skip=0`, fn: 'responses' },
  { name: 'responses id search', url: `/group-responses/responses/${GROUP}?id=abc`, fn: 'responses' },
  { name: 'responses by form', url: `/group-responses/byFormId/${GROUP}/form-1?limit=5&skip=2`, fn: 'byFormId' },
  { name: 'one value', url: `/group-responses/variable/${GROUP}/r1/v1`, fn: 'variableValue' },
  { name: 'read one', url: `/group-responses/read/${GROUP}/r1`, fn: 'read' },
]
const DASHBOARD_URL = `/group-dashboard/byMonthAndFormId/${GROUP}/2026-11-form-1`

describe('core.module.ts gates the response reads', () => {
  it('gates both controllers', () => {
    expect(gates.get(GroupResponsesController)).toBeTruthy()
    expect(gates.get(GroupDashboardController)).toBeTruthy()
  })
})

describe.each(DATA_ROUTES)('$name (can_access_data)', ({ url, fn }) => {
  it('admits a data-access member of this group', async () => {
    const res = await request(http).get(url).set('Authorization', dataMember)
    expect(res.status).toBe(200)
    expect(service[fn]).toHaveBeenCalled()
  })
  it('refuses a member without can_access_data, before any read', async () => {
    const res = await request(http).get(url).set('Authorization', plainMember)
    expect(res.status).toBe(403)
    expect(service[fn]).not.toHaveBeenCalled()
  })
  it('refuses a dashboard-only member', async () => {
    const res = await request(http).get(url).set('Authorization', dashboardMember)
    expect(res.status).toBe(403)
    expect(service[fn]).not.toHaveBeenCalled()
  })
  it('refuses a non-session credential such as the site upload token (finding 47)', async () => {
    const res = await request(http).get(url).set('Authorization', 'site-upload-token-value')
    expect(res.status).toBe(401)
    expect(service[fn]).not.toHaveBeenCalled()
  })
  it('refuses can_access_data held in another group', async () => {
    const res = await request(http).get(url).set('Authorization', dataStranger)
    expect(res.status).toBe(403)
    expect(service[fn]).not.toHaveBeenCalled()
  })
})

describe('by month and form (dashboard): can_access_data OR can_access_dashboard', () => {
  it.each([['dashboard member', dashboardMember], ['data member', dataMember]])('admits a %s', async (_n, token) => {
    const res = await request(http).get(DASHBOARD_URL).set('Authorization', token)
    expect(res.status).toBe(200)
    expect(service.byMonthAndFormId).toHaveBeenCalledWith(GROUP, '2026-11-form-1', undefined, undefined)
  })
  it.each([['plain member', plainMember], ['stranger', dataStranger]])('refuses a %s', async (_n, token) => {
    const res = await request(http).get(DASHBOARD_URL).set('Authorization', token)
    expect(res.status).toBe(403)
    expect(service.byMonthAndFormId).not.toHaveBeenCalled()
  })
})

describe('arguments reach the one service', () => {
  it('responses: limit, skip and id search', async () => {
    await request(http).get(`/group-responses/responses/${GROUP}?limit=10&skip=20&id=abc`).set('Authorization', dataMember)
    expect(service.responses).toHaveBeenCalledWith(GROUP, { limit: '10', skip: '20', id: 'abc' })
  })
  it('by form: form id, limit, skip', async () => {
    await request(http).get(`/group-responses/byFormId/${GROUP}/form-1?limit=5&skip=2`).set('Authorization', dataMember)
    expect(service.byFormId).toHaveBeenCalledWith(GROUP, 'form-1', '5', '2')
  })
  it('one value: typed text is served as text/plain, never as a page', async () => {
    service.variableValue.mockResolvedValueOnce({ type: 'text/plain', body: '<b>x</b>' })
    const res = await request(http).get(`/group-responses/variable/${GROUP}/r1/v1?part=2`).set('Authorization', dataMember)
    expect(service.variableValue).toHaveBeenCalledWith(GROUP, 'r1', 'v1', '2')
    expect(res.headers['content-type']).toMatch(/^text\/plain/)
    expect(res.text).toBe('<b>x</b>')
  })
  it('one value: a missing media file is a 404', async () => {
    service.variableValue.mockResolvedValueOnce({ notFound: true })
    const res = await request(http).get(`/group-responses/variable/${GROUP}/r1/v1`).set('Authorization', dataMember)
    expect(res.status).toBe(404)
  })
})

describe('read one: CouchDB endpoints are not documents', () => {
  it.each(['_all_docs', '_design', '_changes'])('refuses %s before any read', async (id) => {
    const res = await request(http).get(`/group-responses/read/${GROUP}/${id}`).set('Authorization', dataMember)
    expect(res.status).toBe(400)
    expect(service.read).not.toHaveBeenCalled()
  })
})

// Run-5 #13: an old browser's cookie GET is admitted without Origin, so no route here may write on GET.
describe('real verbs: writes are POST, reads are GET', () => {
  const WRITES = [['update', 'update'], ['create', 'create'], ['query', 'find'], ['search', 'search'], ['index', 'index']]
  it.each(WRITES)('%s refuses GET before any call', async (route, fn) => {
    const res = await request(http).get(`/group-responses/${route}/${GROUP}`).set('Authorization', dataMember)
    expect(res.status).toBe(404)
    expect(service[fn]).not.toHaveBeenCalled()
  })
  it.each(WRITES)('%s admits POST', async (route, fn) => {
    const res = await request(http).post(`/group-responses/${route}/${GROUP}`).set('Authorization', dataMember).send({})
    expect(res.status).toBeLessThan(300)
    expect(service[fn]).toHaveBeenCalled()
  })
  it.each([`/group-responses/read/${GROUP}/r1`, `/group-responses/responses/${GROUP}`, DASHBOARD_URL])('%s refuses POST', async (url) => {
    const res = await request(http).post(url).set('Authorization', dataMember).send({})
    expect(res.status).toBe(404)
  })
})
