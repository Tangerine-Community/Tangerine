/**
 * Boots the real Nest data-plane controllers behind the gates `core.module.ts` applies, asserting both sides:
 * the group's own member is admitted; a member of another group, or of this group without the permission, gets 403.
 * The gate covers the whole controller, so every verb `@All` answers is checked.
 */
import { Test } from '@nestjs/testing'
import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common'
import { GroupResponsesController } from './group-responses/group-responses.controller'
import { GroupIssuesController } from './group-issues/group-issues.controller'
import { GroupDeviceManageController } from './group-device/group-device-manage.controller'
import { GroupResponsesService } from '../shared/services/group-responses/group-responses.service'
import { GroupIssuesService } from '../shared/services/group-issues/group-issues.service'
import { GroupDeviceService } from '../shared/services/group-device/group-device.service'

const request = require('supertest')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-eclipse'

const tokenWith = (username, groupName, permissions) => createLoginJWT({
  username,
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName, permissions }] }
})

/** In THIS group, holds the permission each gate asks for -- the caller the route exists for. */
const dataMember = tokenWith('salma', GROUP, ['can_access_data'])
const issuesMember = tokenWith('salma', GROUP, ['can_access_issues'])
const devicesMember = tokenWith('salma', GROUP, ['can_access_devices'])
/** Holds the SAME permission, but in ANOTHER group -- the cross-group attacker of finding 105. */
const dataStranger = tokenWith('mallory', OTHER, ['can_access_data'])
const issuesStranger = tokenWith('mallory', OTHER, ['can_access_issues'])
const devicesStranger = tokenWith('mallory', OTHER, ['can_access_devices'])
/** A member of THIS group who simply lacks the permission. */
const plainMember = tokenWith('pat', GROUP, ['can_access_forms'])

const responsesServiceMock = {
  read: jest.fn().mockResolvedValue({ _id: 'r1' }),
  create: jest.fn().mockResolvedValue({ _id: 'r-new' }),
  update: jest.fn().mockResolvedValue({ _id: 'r1' }),
  list: jest.fn().mockResolvedValue([]),
}
const issuesServiceMock = { query: jest.fn().mockResolvedValue([]) }
const deviceServiceMock = {
  list: jest.fn().mockResolvedValue([]),
  read: jest.fn().mockResolvedValue({ _id: 'd1', token: 'secret' }),
  reset: jest.fn().mockResolvedValue({ _id: 'd1' }),
  delete: jest.fn().mockResolvedValue({}),
}

// Mounted exactly the way core.module.ts mounts these two controllers: the real controller behind
// isAuthenticated + a group gate. Only the services are doubles, so no database is touched; routing
// and middleware are the application's own.
@Module({
  controllers: [GroupResponsesController, GroupIssuesController, GroupDeviceManageController],
  providers: [
    { provide: GroupResponsesService, useValue: responsesServiceMock },
    { provide: GroupIssuesService, useValue: issuesServiceMock },
    { provide: GroupDeviceService, useValue: deviceServiceMock },
  ],
})
class TestCoreModule implements NestModule {
  configure (consumer: MiddlewareConsumer) {
    consumer.apply(isAuthenticated, permitOnGroupIf('can_access_data')).forRoutes(GroupResponsesController)
    consumer.apply(isAuthenticated, permitOnGroupIf('can_access_issues')).forRoutes(GroupIssuesController)
    consumer.apply(isAuthenticated, permitOnGroupIf('can_access_devices')).forRoutes(GroupDeviceManageController)
  }
}

let app
let http
beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [TestCoreModule] }).compile()
  app = moduleRef.createNestApplication()
  // The real app parses cookies before anything reads them, and the editor authenticates with
  // nothing else -- without this the cookie axis cannot be exercised here at all.
  app.use(require('cookie-parser')())
  await app.init()
  http = app.getHttpServer()
})
afterAll(async () => { if (app) { await app.close() } })
beforeEach(() => {
  responsesServiceMock.read.mockClear()
  responsesServiceMock.create.mockClear()
  responsesServiceMock.update.mockClear()
  issuesServiceMock.query.mockClear()
  deviceServiceMock.list.mockClear()
  deviceServiceMock.read.mockClear()
})

describe('group-responses -- the admit side', () => {
  it('admits this group\'s data-access member and reaches the service', async () => {
    const res = await request(http).get(`/group-responses/read/${GROUP}/r1`).set('Authorization', dataMember)
    expect(res.status).toBeGreaterThanOrEqual(200)
    expect(res.status).toBeLessThan(300)
    expect(responsesServiceMock.read).toHaveBeenCalledWith(GROUP, 'r1')
  })
})

/**
 * The editor sends no Authorization header (cookie auth); handlers must credit the caller from `req.user.name`, not re-decode the header.
 * Asserts the caller is credited by name, not merely admitted.
 */
describe('group-responses -- who an edit is credited to', () => {
  it('credits the cookie-authenticated caller on update, the way the editor authenticates', async () => {
    const res = await request(http)
      .post(`/group-responses/update/${GROUP}`)
      .set('Cookie', `Authorization=${dataMember}`)
      .set('Origin', 'https://localhost')
      .send({ response: { _id: 'r1' } })
    expect(res.status).toBeLessThan(300)
    expect(responsesServiceMock.update).toHaveBeenCalledWith(GROUP,
      expect.objectContaining({ _id: 'r1', tangerineModifiedByUserId: 'salma' }))
  })

  it('credits the cookie-authenticated caller on patch', async () => {
    const res = await request(http)
      .patch(`/group-responses/patch/${GROUP}/r1`)
      .set('Cookie', `Authorization=${dataMember}`)
      .set('Origin', 'https://localhost')
      .send({ archived: true })
    expect(res.status).toBeLessThan(300)
    expect(responsesServiceMock.update).toHaveBeenCalledWith(GROUP,
      expect.objectContaining({ archived: true, tangerineModifiedByUserId: 'salma' }))
  })

  // The header axis still works -- the APK and every non-browser caller use it.
  it('still credits a header-authenticated caller', async () => {
    const res = await request(http)
      .post(`/group-responses/update/${GROUP}`)
      .set('Authorization', dataMember)
      .send({ response: { _id: 'r1' } })
    expect(res.status).toBeLessThan(300)
    expect(responsesServiceMock.update).toHaveBeenCalledWith(GROUP,
      expect.objectContaining({ tangerineModifiedByUserId: 'salma' }))
  })
})

describe('group-responses -- cross-group refusal (finding 105)', () => {
  it('refuses a member of another group holding the same permission (read)', async () => {
    const res = await request(http).get(`/group-responses/read/${GROUP}/r1`).set('Authorization', dataStranger)
    expect(res.status).toBe(403)
    expect(responsesServiceMock.read).not.toHaveBeenCalled()
  })
  it('refuses the cross-group caller on a WRITE too (create), not only reads', async () => {
    const res = await request(http).post(`/group-responses/create/${GROUP}`).set('Authorization', dataStranger).send({ response: { _id: 'x' } })
    expect(res.status).toBe(403)
    expect(responsesServiceMock.create).not.toHaveBeenCalled()
  })
  it('refuses a member of this group who lacks can_access_data', async () => {
    const res = await request(http).get(`/group-responses/read/${GROUP}/r1`).set('Authorization', plainMember)
    expect(res.status).toBe(403)
    expect(responsesServiceMock.read).not.toHaveBeenCalled()
  })
})

describe('group-issues -- both sides', () => {
  it('admits this group\'s issues-access member and reaches the service', async () => {
    const res = await request(http).post(`/group-issues/query/${GROUP}`).set('Authorization', issuesMember).send({ options: {} })
    expect(res.status).toBeGreaterThanOrEqual(200)
    expect(res.status).toBeLessThan(300)
    expect(issuesServiceMock.query).toHaveBeenCalled()
  })
  it('refuses a member of another group holding can_access_issues there', async () => {
    const res = await request(http).post(`/group-issues/query/${GROUP}`).set('Authorization', issuesStranger).send({ options: {} })
    expect(res.status).toBe(403)
    expect(issuesServiceMock.query).not.toHaveBeenCalled()
  })
})

describe('group-device-manage -- both sides', () => {
  it('admits this group\'s devices-access member and reaches the service', async () => {
    const res = await request(http).get(`/group-device-manage/list/${GROUP}`).set('Authorization', devicesMember)
    expect(res.status).toBeGreaterThanOrEqual(200)
    expect(res.status).toBeLessThan(300)
    expect(deviceServiceMock.list).toHaveBeenCalledWith(GROUP)
  })
  it('refuses a member of another group holding can_access_devices there (no device-token leak)', async () => {
    const res = await request(http).get(`/group-device-manage/read/${GROUP}/d1`).set('Authorization', devicesStranger)
    expect(res.status).toBe(403)
    expect(deviceServiceMock.read).not.toHaveBeenCalled()
  })
  it('refuses a member of this group who lacks can_access_devices', async () => {
    const res = await request(http).get(`/group-device-manage/list/${GROUP}`).set('Authorization', plainMember)
    expect(res.status).toBe(403)
    expect(deviceServiceMock.list).not.toHaveBeenCalled()
  })
})

// Audit run-4 #9: a state-changing route must not answer GET, or a link or <img> on any same-site page
// spends the admin's cookie on it. Device delete/reset are POST, response patch is PATCH, and the unused
// response delete route is gone.
describe('state-changing routes do not answer GET', () => {
  const cookieGet = (url) => request(http).get(url).set('Cookie', `Authorization=${devicesMember}`)
  it('refuses GET on device delete and reset', async () => {
    expect((await cookieGet(`/group-device-manage/delete/${GROUP}/d1`)).status).toBe(404)
    expect((await cookieGet(`/group-device-manage/reset/${GROUP}/d1`)).status).toBe(404)
    expect(deviceServiceMock.delete).not.toHaveBeenCalled()
    expect(deviceServiceMock.reset).not.toHaveBeenCalled()
  })
  it('admit: POST device delete and reset reach the service', async () => {
    expect((await request(http).post(`/group-device-manage/delete/${GROUP}/d1`).set('Authorization', devicesMember)).status).toBeLessThan(300)
    expect((await request(http).post(`/group-device-manage/reset/${GROUP}/d1`).set('Authorization', devicesMember)).status).toBeLessThan(300)
    expect(deviceServiceMock.delete).toHaveBeenCalledWith(GROUP, 'd1')
    expect(deviceServiceMock.reset).toHaveBeenCalledWith(GROUP, 'd1')
  })
  it('refuses GET on response patch', async () => {
    const res = await request(http).get(`/group-responses/patch/${GROUP}/r1`).set('Cookie', `Authorization=${dataMember}`)
    expect(res.status).toBe(404)
    expect(responsesServiceMock.update).not.toHaveBeenCalled()
  })
  it('the response delete route no longer exists', async () => {
    for (const method of ['get', 'post', 'delete']) {
      expect((await request(http)[method](`/group-responses/delete/${GROUP}/r1`).set('Authorization', dataMember)).status).toBe(404)
    }
  })
})
