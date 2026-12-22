/**
 * Group read and list return an allow-list of group fields (default deny), never the whole stored document.
 * Secret parts (entry code, survey upload keys, release buildIds) are read through their own gated routes.
 */
import { Test } from '@nestjs/testing'
import { Module, MiddlewareConsumer, NestModule, RequestMethod } from '@nestjs/common'
import * as fs from 'fs'
import * as path from 'path'
import { GroupController } from './group.controller'
import { GroupService } from '../../shared/services/group/group.service'
import { TangerineConfigService } from '../../shared/services/tangerine-config/tangerine-config.service'
import { UserService } from '../../shared/services/user/user.service'

const request = require('supertest')
const { createLoginJWT } = require('../../auth-utils')
const isAuthenticated = require('../../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../../middleware/permitted.js')

const GROUP = 'group-sunrise'

const storedGroup = () => ({
  _id: GROUP,
  _rev: '7-abc',
  label: 'Sunrise',
  created: '2026-01-01T00:00:00.000Z',
  roles: [{ role: 'Admin', permissions: ['can_access_data'] }],
  releases: [{ buildId: 'secret-release-uuid', releaseType: 'prod' }],
  onlineSurveys: [{ formId: 'f1', published: true, uploadKey: 'secret-upload-key' }],
  someFieldAddedNextYear: 'not yet reviewed',
  config: {
    sync: { couchdbSync: true },
    improvedSync: { mode: 'improved', syncLevel: '2-way', entryCode: 'K7QM2XPD' }
  }
})

const memberToken = createLoginJWT({
  username: 'salma',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_access_forms'] }] }
})
const syncAdminToken = createLoginJWT({
  username: 'headteacher',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_access_configure_sync'] }] }
})
const releaserToken = createLoginJWT({
  username: 'deployer',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_access_releases'] }] }
})
const otherGroupReleaserToken = createLoginJWT({
  username: 'deployer2',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-harbour', permissions: ['can_access_releases'] }] }
})
const otherGroupSyncAdminToken = createLoginJWT({
  username: 'stranger',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-harbour', permissions: ['can_access_configure_sync'] }] }
})

const groupServiceMock = {
  read: jest.fn(async () => storedGroup()),
  listGroups: jest.fn(async () => [storedGroup()]),
}

@Module({
  controllers: [GroupController],
  providers: [
    { provide: GroupService, useValue: groupServiceMock },
    { provide: TangerineConfigService, useValue: { config: () => ({ userOneUsername: 'user1' }) } },
    { provide: UserService, useValue: { getUserByUsername: async () => ({ groups: [{ groupName: GROUP }] }) } },
  ],
})
class TestGroupModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(isAuthenticated).forRoutes(GroupController)
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_configure_sync'))
      .forRoutes({ path: 'nest/group/sync/:groupId', method: RequestMethod.GET })
    consumer
      .apply(isAuthenticated, permitOnGroupIf('can_access_releases'))
      .forRoutes({ path: 'nest/group/releases/:groupId', method: RequestMethod.GET })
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

const ALLOWED = { _id: GROUP, label: 'Sunrise', created: '2026-01-01T00:00:00.000Z', config: { improvedSync: { mode: 'improved' } } }

describe('GET /nest/group/read/:groupId', () => {
  it('returns exactly the allow-listed fields: id, label, created date and the sync mode', async () => {
    const res = await request(http).get(`/nest/group/read/${GROUP}`).set('Authorization', memberToken)
    expect(res.status).toBe(200)
    expect(res.body).toEqual(ALLOWED)
  })

  it('returns the same, and no more, to a sync administrator (the settings have their own route)', async () => {
    const res = await request(http).get(`/nest/group/read/${GROUP}`).set('Authorization', syncAdminToken)
    expect(res.body).toEqual(ALLOWED)
  })

  it('does not carry a group without sync settings a made-up config', async () => {
    groupServiceMock.read.mockResolvedValueOnce(<any>{ _id: GROUP, label: 'Sunrise' })
    const res = await request(http).get(`/nest/group/read/${GROUP}`).set('Authorization', memberToken)
    expect(res.body).toEqual({ _id: GROUP, label: 'Sunrise' })
  })
})

describe('GET /nest/group/list', () => {
  it('returns each group with only the allow-listed fields', async () => {
    const res = await request(http).get('/nest/group/list').set('Authorization', memberToken)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([ALLOWED])
  })
})

describe('GET /nest/group/sync/:groupId -- the Sync Setup screen\'s own read', () => {
  it('ADMIT: gives the group sync administrator the full settings, entry code included', async () => {
    const res = await request(http).get(`/nest/group/sync/${GROUP}`).set('Authorization', syncAdminToken)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ mode: 'improved', syncLevel: '2-way', entryCode: 'K7QM2XPD' })
  })

  it('refuses a member without can_access_configure_sync', async () => {
    const res = await request(http).get(`/nest/group/sync/${GROUP}`).set('Authorization', memberToken)
    expect(res.status).toBe(403)
  })

  it('refuses a sync administrator of a different group', async () => {
    const res = await request(http).get(`/nest/group/sync/${GROUP}`).set('Authorization', otherGroupSyncAdminToken)
    expect(res.status).toBe(403)
  })

  it('answers an empty object for a group that has no sync settings yet', async () => {
    groupServiceMock.read.mockResolvedValueOnce(<any>{ _id: GROUP, label: 'Sunrise' })
    const res = await request(http).get(`/nest/group/sync/${GROUP}`).set('Authorization', syncAdminToken)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({})
  })
})

describe('GET /nest/group/releases/:groupId -- read by the release history screens', () => {
  // Each release's buildId is the secret part of its public URL (/releases/<type>/pwas/<group>... is
  // served without sign-in), so the history belongs to the people who may release.
  it('ADMIT: gives a holder of can_access_releases the history', async () => {
    const res = await request(http).get(`/nest/group/releases/${GROUP}`).set('Authorization', releaserToken)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([{ buildId: 'secret-release-uuid', releaseType: 'prod' }])
  })

  it('refuses a member without can_access_releases', async () => {
    const res = await request(http).get(`/nest/group/releases/${GROUP}`).set('Authorization', memberToken)
    expect(res.status).toBe(403)
  })

  it('refuses a releaser of a different group', async () => {
    const res = await request(http).get(`/nest/group/releases/${GROUP}`).set('Authorization', otherGroupReleaserToken)
    expect(res.status).toBe(403)
  })

  it('answers an empty list for a group that never released', async () => {
    groupServiceMock.read.mockResolvedValueOnce(<any>{ _id: GROUP, label: 'Sunrise' })
    const res = await request(http).get(`/nest/group/releases/${GROUP}`).set('Authorization', releaserToken)
    expect(res.body).toEqual([])
  })
})

describe('what core.module.ts actually mounts', () => {
  it('gates the release history read on can_access_releases', () => {
    const moduleSource = fs.readFileSync(path.join(__dirname, '..', 'core.module.ts'), 'utf8')
    expect(moduleSource).toMatch(/permitOnGroupIf\(['"]can_access_releases['"]\)[\s\S]{0,120}nest\/group\/releases\/:groupId['"], method: RequestMethod\.GET/)
  })

  const moduleSource = fs.readFileSync(path.join(__dirname, '..', 'core.module.ts'), 'utf8')
  it('gates the sync settings read on can_access_configure_sync', () => {
    expect(moduleSource).toMatch(/permitOnGroupIf\(['"]can_access_configure_sync['"]\)[\s\S]{0,120}nest\/group\/sync\/:groupId['"], method: RequestMethod\.GET/)
  })
})
