/**
 * The real Nest mount of `GroupController`, driven over every HTTP verb: an `@All` handler must not
 * be reachable by PUT/PATCH/DELETE past the POST-scoped permission middleware.
 * Asserts both sides: unpermitted verbs are refused, and an authorized POST is admitted.
 */
import { Test } from '@nestjs/testing'
import { Module, MiddlewareConsumer, NestModule, RequestMethod } from '@nestjs/common'
import { GroupController } from './group.controller'
import { GroupService } from '../../shared/services/group/group.service'
import { TangerineConfigService } from '../../shared/services/tangerine-config/tangerine-config.service'
import { UserService } from '../../shared/services/user/user.service'

const request = require('supertest')
const { createLoginJWT } = require('../../auth-utils')
const isAuthenticated = require('../../middleware/is-authenticated.js')
const { permit, permitOnGroupIf } = require('../../middleware/permitted.js')

const GROUP = 'group-sunrise'

/** Holds the group permission the `update` gate asks for -- the caller this route exists for. */
const syncAdminToken = createLoginJWT({
  username: 'headteacher',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_access_configure_sync'] }] }
})
/** Holds the sitewide permission the `create` gate asks for. */
const groupCreatorToken = createLoginJWT({
  username: 'founder',
  permissions: { sitewidePermissions: ['can_create_group'], groupPermissions: [] }
})
/** Signed in, a member of the group, but holds neither gated permission. */
const plainUserToken = createLoginJWT({
  username: 'salma',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_access_forms'] }] }
})

const groupServiceMock = {
  updateSyncSettings: jest.fn().mockResolvedValue(undefined),
  create: jest.fn().mockResolvedValue({ _id: 'group-new' }),
}

// Mounted the way core.module.ts mounts it: the real controller (its decorators decide which verbs
// each handler answers) behind the exact POST-scoped gates. Only the group service is a double, so
// no database is touched; the routing and the middleware are the application's own.
@Module({
  controllers: [GroupController],
  providers: [
    { provide: GroupService, useValue: groupServiceMock },
    { provide: TangerineConfigService, useValue: {} },
    { provide: UserService, useValue: {} },
  ],
})
class TestGroupModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(isAuthenticated, permit(['can_create_group']))
      .forRoutes({ path: 'nest/group/create', method: RequestMethod.POST })
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_configure_sync'))
      .forRoutes({ path: 'nest/group/sync/:groupId', method: RequestMethod.POST })
  }
}

let app
let http
beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [TestGroupModule] }).compile()
  app = moduleRef.createNestApplication()
  await app.init()
  http = app.getHttpServer()
})
afterAll(async () => { if (app) { await app.close() } })
beforeEach(() => { groupServiceMock.updateSyncSettings.mockClear(); groupServiceMock.create.mockClear() })

/** A full sync administrator of a DIFFERENT group: signed in, permitted, and a stranger here. */
const otherGroupSyncAdminToken = createLoginJWT({
  username: 'stranger',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-harbour', permissions: ['can_access_configure_sync'] }] }
})
const SETTINGS = { mode: 'improved', syncLevel: '2-way' }

describe('POST /nest/group/sync/:groupId -- the admit side', () => {
  it('admits the group sync administrator and hands the service ONLY the sync settings', async () => {
    const res = await request(http).post(`/nest/group/sync/${GROUP}`).set('Authorization', syncAdminToken)
      .send({ improvedSync: SETTINGS, resetUserSyncSettings: true, roles: [{ role: 'x' }], label: 'planted' })
    expect(res.status).toBeGreaterThanOrEqual(200)
    expect(res.status).toBeLessThan(300)
    expect(groupServiceMock.updateSyncSettings).toHaveBeenCalledWith(GROUP, SETTINGS, true)
  })
  it('passes the reset flag only when it is literally true', async () => {
    await request(http).post(`/nest/group/sync/${GROUP}`).set('Authorization', syncAdminToken)
      .send({ improvedSync: SETTINGS, resetUserSyncSettings: 'true' })
    expect(groupServiceMock.updateSyncSettings).toHaveBeenCalledWith(GROUP, SETTINGS, false)
  })
  it('refuses a member who lacks can_access_configure_sync', async () => {
    const res = await request(http).post(`/nest/group/sync/${GROUP}`).set('Authorization', plainUserToken).send({ improvedSync: SETTINGS })
    expect(res.status).toBe(403)
    expect(groupServiceMock.updateSyncSettings).not.toHaveBeenCalled()
  })
  it('refuses a sync administrator of a different group', async () => {
    const res = await request(http).post(`/nest/group/sync/${GROUP}`).set('Authorization', otherGroupSyncAdminToken).send({ improvedSync: SETTINGS })
    expect(res.status).toBe(403)
    expect(groupServiceMock.updateSyncSettings).not.toHaveBeenCalled()
  })
})

describe('/nest/group/sync/:groupId -- verbs the POST-scoped gate does not cover', () => {
  // GET on this path is the gated settings READ (group-read-view.spec.ts), not the write.
  for (const verb of ['put', 'patch', 'delete']) {
    it(`does not reach the write handler on ${verb.toUpperCase()}`, async () => {
      const res = await request(http)[verb](`/nest/group/sync/${GROUP}`).set('Authorization', syncAdminToken).send({ improvedSync: SETTINGS })
      expect(res.status).toBe(404)
      expect(groupServiceMock.updateSyncSettings).not.toHaveBeenCalled()
    })
  }
})

describe('the whole-document write is gone', () => {
  for (const verb of ['post', 'put']) {
    it(`${verb.toUpperCase()} /nest/group/update no longer exists`, async () => {
      const res = await request(http)[verb]('/nest/group/update').set('Authorization', syncAdminToken).send({ group: { _id: GROUP } })
      expect(res.status).toBe(404)
    })
  }
})

describe('POST /nest/group/create -- the admit side', () => {
  it('admits a holder of the sitewide can_create_group and reaches the service', async () => {
    const res = await request(http).post('/nest/group/create').set('Authorization', groupCreatorToken).send({ label: 'X', contentSet: 'y' })
    expect(res.status).toBeGreaterThanOrEqual(200)
    expect(res.status).toBeLessThan(300)
    expect(groupServiceMock.create).toHaveBeenCalled()
  })
  it('still refuses a caller without can_create_group', async () => {
    const res = await request(http).post('/nest/group/create').set('Authorization', plainUserToken).send({ label: 'X', contentSet: 'y' })
    expect(res.status).toBe(403)
    expect(groupServiceMock.create).not.toHaveBeenCalled()
  })
})

describe('/nest/group/create -- verbs the POST-scoped gate does not cover', () => {
  for (const verb of ['put', 'patch', 'delete']) {
    it(`does not reach the create handler on ${verb.toUpperCase()}`, async () => {
      const res = await request(http)[verb]('/nest/group/create').set('Authorization', groupCreatorToken).send({ label: 'X', contentSet: 'y' })
      expect(res.status).toBe(404)
      expect(groupServiceMock.create).not.toHaveBeenCalled()
    })
  }
})
