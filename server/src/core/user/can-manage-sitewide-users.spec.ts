/**
 * can-manage-sitewide-users: with T_USER1_MANAGED_SERVER_USERS on, only the configured superuser gets 'true'.
 */
import { UserController } from './user.controller'

const controllerWith = (config) => new UserController(<any>{ config: () => config })
const asUser = (name) => ({ user: { name } })

describe('can-manage-sitewide-users reads the superuser name from config', () => {
  const managed = { user1ManagedServerUsers: true, userOneUsername: 'rootadmin' }

  it('answers true for the configured superuser', () => {
    expect(controllerWith(managed).permissionCanManageSitewideUsers(asUser('rootadmin'))).toBe('true')
  })

  it('answers false for an ordinary account named user1', () => {
    expect(controllerWith(managed).permissionCanManageSitewideUsers(asUser('user1'))).toBe('false')
  })

  it('answers true for anyone when superuser-only management is off', () => {
    const open = { user1ManagedServerUsers: false, userOneUsername: 'rootadmin' }
    expect(controllerWith(open).permissionCanManageSitewideUsers(asUser('anyone'))).toBe('true')
  })
})
