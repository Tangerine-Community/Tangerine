const { formsSyncWarnings } = require('./forms-sync-warnings')

const form = (id, couchdbSyncSettings, title = id) => ({ id, title, couchdbSyncSettings })
const codes = warnings => warnings.map(warning => warning.code)

describe('formsSyncWarnings -- form sync settings that leak records, said in the import preview', () => {
  it('warns when other people\'s profiles are set to download', () => {
    const warnings = formsSyncWarnings([form('user-profile', { enabled: true, pull: true, push: true })])
    expect(warnings).toEqual([{
      code: 'PROFILE_DOWNLOAD_ON',
      value: 'user-profile',
      message: "Other people's profiles are going to tablets in this group. Switch it off on the editor's form sync screen."
    }])
  })

  it('ADMIT: no sync settings anywhere, no warning', () => {
    expect(formsSyncWarnings([form('user-profile'), form('observation')])).toEqual([])
  })

  it('never lists a form for its location setting: Download is always by location', () => {
    const forms = [form('observation', { pull: true, filterByLocation: false })]
    expect(codes(formsSyncWarnings(forms))).toEqual([])
  })

  it('reads a missing or malformed forms list as no forms', () => {
    expect(formsSyncWarnings(undefined)).toEqual([])
    expect(formsSyncWarnings([null, {}])).toEqual([])
  })
})
