/**
 * TangyModules memoises location lists for CSV/MySQL exports. It used to keep ONE list set per
 * process, filled from whichever group was exported first, so a second group's export resolved its
 * location ids against the first group's lists: wrong or blank location labels.
 */
const os = require('os')
const fs = require('fs')
const path = require('path')

describe('TangyModules location-list cache', () => {
  let modules
  const lists = {
    'group-a': [{ path: 'location-list.json', id: 'a' }],
    'group-b': [{ path: 'location-list.json', id: 'b' }]
  }

  beforeEach(() => {
    delete process.env.T_MODULES
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tangy-modules-'))
    modules = require('./index.js')(dir)
    jest.spyOn(modules, 'initLocationLists').mockImplementation(async (groupId) => lists[groupId])
  })

  it('admit: a group reads its own lists, once', async () => {
    expect((await modules.getLocationListsByLocationSrc('group-a', 'location-list.json')).id).toBe('a')
    expect((await modules.getLocationListsByLocationSrc('group-a', 'location-list.json')).id).toBe('a')
    expect(modules.initLocationLists).toHaveBeenCalledTimes(1)
  })

  it('a second group gets its own lists, not the first group\'s', async () => {
    await modules.getLocationListsByLocationSrc('group-a', 'location-list.json')
    expect((await modules.getLocationListsByLocationSrc('group-b', 'location-list.json')).id).toBe('b')
    expect((await modules.getLocationLists('group-b'))[0].id).toBe('b')
  })

  it('getLocationLists is per group too', async () => {
    await modules.getLocationLists('group-a')
    expect((await modules.getLocationLists('group-b'))[0].id).toBe('b')
  })

  it('a cleared cache (location-store bustCache sets null) is read again', async () => {
    await modules.getLocationLists('group-a')
    modules.locationLists = null
    expect((await modules.getLocationLists('group-a'))[0].id).toBe('a')
    expect(modules.initLocationLists).toHaveBeenCalledTimes(2)
  })
})
