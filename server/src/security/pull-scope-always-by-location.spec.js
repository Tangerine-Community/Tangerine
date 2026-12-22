/**
 * A form set to Download comes down by the user's locations, with any stored value of `filterByLocation` in forms.json.
 * Own records, "collected here" and assigned records are separate axes and are not narrowed.
 */
let mockForms = []
jest.mock('fs-extra', () => ({ ...jest.requireActual('fs-extra'), readJson: async () => mockForms }))

const { formInfosFor, docInPullScope } = require('./pull-scope.js')
const { manifestKeysFor } = require('../../../shared/sync/manifest-view-map.js')

const GROUP = 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847'
const HERE = { school: 'S1' }
const AWAY = { school: 'S2' }
const doc = (extra) => ({ _id: 'r1', form: { id: 'visit' }, location: AWAY, createdBy: 'other', ...extra })

async function detailsFor (settings) {
  mockForms = [{ id: 'visit', couchdbSyncSettings: settings }]
  return {
    formInfos: await formInfosFor(GROUP),
    deviceSyncLocations: [{ value: [{ level: 'school', value: 'S1' }] }],
    collectedAtLocations: [{ value: [{ level: 'school', value: 'S1' }] }],
    createdByUserId: 'me', syncCreatedByMe: true, pullOwnRecordsOnly: false
  }
}

const OFF = { enabled: true, push: true, pull: true, filterByLocation: false }

describe('Download always means "at the user\'s locations"', () => {
  it('with filterByLocation off in forms.json, another location\'s record is refused', async () => {
    const details = await detailsFor(OFF)
    expect(docInPullScope(doc(), details)).toBe(false)
  })

  it('the manifest asks by location too, never for the whole form', async () => {
    const keys = manifestKeysFor(await detailsFor(OFF), 'client')
    expect(keys).toContainEqual(['location', 'school', 'S1', 'visit'])
    expect(keys).not.toContainEqual(['form', 'visit'])
  })

  it('ADMIT: a record at the user\'s location comes down', async () => {
    expect(docInPullScope(doc({ location: HERE }), await detailsFor(OFF))).toBe(true)
  })

  it('ADMIT: own, collected-here and assigned records come down from any location', async () => {
    const details = await detailsFor(OFF)
    expect(docInPullScope(doc({ createdBy: 'me' }), details)).toBe(true)
    expect(docInPullScope(doc({ collectedAt: HERE }), details)).toBe(true)
    expect(docInPullScope(doc({ accessUserIds: ['me'] }), details)).toBe(true)
  })

  it('a form not set to Download stays refused on every axis, and its settings are not changed', async () => {
    const details = await detailsFor({ enabled: true, push: true, pull: false, filterByLocation: false })
    expect(docInPullScope(doc({ location: HERE, createdBy: 'me' }), details)).toBe(false)
    expect(details.formInfos[0].couchdbSyncSettings.filterByLocation).toBe(false)
  })

  it('reads a form with no settings, and a null entry, as they are', async () => {
    mockForms = [null, { id: 'plain' }]
    expect(await formInfosFor(GROUP)).toEqual([null, { id: 'plain' }])
  })
})
