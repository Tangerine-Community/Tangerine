/**
 * The per-user last-sync stamp on the pull axis: no clause matches it.
 * The fixture is built by the real `writeSyncStamp`.
 */
const { docInPullScope } = require('./pull-scope.js')
const { writeSyncStamp, syncStampId } = require('./sync-stamp.js')

const TEACHER = 'teacher-profile-id'
const OTHER = 'other-teacher-profile-id'
const LOCATION = { Region: 'TZ54', District: 'TZ540112', Shehia: 'TZ5401122151', School: '12210517' }

const FORM = { id: 'a-form', couchdbSyncSettings: { enabled: true, pull: true, push: true } }

/** A teacher scoped to the school the stamp names. */
const teacher = () => ({
  createdByUserId: TEACHER,
  pullOwnRecordsOnly: false,
  deviceSyncLocations: [ { value: [
    { level: 'Region', value: LOCATION.Region },
    { level: 'District', value: LOCATION.District },
    { level: 'Shehia', value: LOCATION.Shehia },
    { level: 'School', value: LOCATION.School }
  ] } ],
  collectedAtLocations: [],
  formInfos: [FORM]
})

/** The stamp exactly as the proxy writes it, captured from the real writer. */
const stampFor = async (userProfileId) => {
  let written = null
  const ok = await writeSyncStamp({
    userProfileId,
    location: LOCATION,
    getDoc: async () => null,
    putDoc: async (doc) => { written = doc },
    now: 1797409553770
  })
  expect(ok).toBe(true)
  return written
}

describe('a device cannot read a sync stamp', () => {

  // The scope used below delivers an ordinary record.
  it('delivers an ordinary record the teacher created', () => {
    expect(docInPullScope(
      { _id: 'r1', form: { id: 'a-form' }, createdBy: TEACHER },
      teacher()
    )).toBe(true)
  })

  it('does NOT deliver the teacher their own sync stamp', async () => {
    expect(docInPullScope(await stampFor(TEACHER), teacher())).toBe(false)
  })

  it('does NOT deliver another user\'s sync stamp', async () => {
    expect(docInPullScope(await stampFor(OTHER), teacher())).toBe(false)
  })

  // The stamp carries none of the four fields the clauses read.
  it('writes only the five fields no clause can match', async () => {
    const stamp = await stampFor(TEACHER)
    expect(stamp._id).toBe(syncStampId(TEACHER))
    expect(Object.keys(stamp).sort()).toEqual(['_id', 'lastSync', 'location', 'type', 'userProfileId'])
  })

  // The two fields that would put the stamp on a device.
  it('would deliver a stamp that carried accessUserIds', async () => {
    const stamp = { ...(await stampFor(TEACHER)), accessUserIds: [TEACHER] }
    expect(docInPullScope(stamp, teacher())).toBe(true)
  })

  it('would deliver a stamp that carried a pulled form id', async () => {
    const stamp = { ...(await stampFor(TEACHER)), form: { id: 'a-form' } }
    expect(docInPullScope(stamp, teacher())).toBe(true)
  })
})
