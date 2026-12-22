/**
 * Every new group gets `_design/roster-guard` whether or not the roster module is enabled
 * (its rules cover every group; only the roster `groupNew` hook used to install it).
 */
const installGuardMock: any = jest.fn(async (..._a: any[]) => 'created')
jest.mock('../../../security/validate-doc-update.js', () => ({
  installGuard: (...a: any[]) => installGuardMock(...a)
}))
jest.mock('src/create-group-database', () => jest.fn(async () => {}))

import { GroupService } from './group.service'

describe('GroupService.create installs the write guard', () => {
  it('installs it on the new group database, with roster not enabled', async () => {
    process.env.T_MODULES = "['csv']"
    const s = Object.create(GroupService.prototype) as any
    s.configService = { config: async () => ({}) }
    // Stop right after the databases exist: the guard must already be in place by then.
    s.groupsDb = { put: async () => { throw new Error('stop') } }

    await expect(s.create('A', undefined, 'user1')).rejects.toThrow('stop')

    expect(installGuardMock).toHaveBeenCalledTimes(1)
    expect(installGuardMock.mock.calls[0][0].name).toMatch(/^group-[0-9a-f-]{36}$/)
  })
})
