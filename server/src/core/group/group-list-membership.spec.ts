/**
 * nest/group/list: the configured superuser sees every group; anyone else sees only the groups their
 * account doc lists (under `groupName` or legacy `name`), and an account with no groups sees an empty list.
 */
import { GroupController } from './group.controller'

const groups = [{ _id: 'group-a', label: 'A' }, { _id: 'group-b', label: 'B' }]

const controllerFor = (userDoc) => new GroupController(
  <any>{ listGroups: async () => groups },
  <any>{ config: () => ({ userOneUsername: 'rootadmin' }) },
  <any>{ getUserByUsername: async () => userDoc }
)
const ids = (list) => list.map(g => g._id)

describe('nest/group/list membership', () => {
  it('lists every group for the configured superuser', async () => {
    expect(ids(await controllerFor(null).list({ user: { name: 'rootadmin' } }))).toEqual(['group-a', 'group-b'])
  })

  it('lists only member groups for an ordinary account named user1', async () => {
    const doc = { groups: [{ groupName: 'group-b' }] }
    expect(ids(await controllerFor(doc).list({ user: { name: 'user1' } }))).toEqual(['group-b'])
  })

  it('counts a legacy `name` membership entry', async () => {
    const doc = { groups: [{ name: 'group-a' }] }
    expect(ids(await controllerFor(doc).list({ user: { name: 'teacher' } }))).toEqual(['group-a'])
  })

  it('returns an empty list for an account with no groups field', async () => {
    expect(await controllerFor({}).list({ user: { name: 'teacher' } })).toEqual([])
  })

  it('returns an empty list when the account doc is missing', async () => {
    expect(await controllerFor(null).list({ user: { name: 'teacher' } })).toEqual([])
  })
})
