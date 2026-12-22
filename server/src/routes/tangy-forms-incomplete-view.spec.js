/**
 * The Incomplete Forms list reads `tangy-form/responsesUnLockedAndNotUploaded`: every unfinished response, uploaded or not.
 * The form lists read only views an installed tablet already holds.
 * Each row carries the synced badge the Complete list shows.
 */
const fs = require('fs')
const path = require('path')
const { TangyFormsQueries } = require('../../../client/src/app/tangy-forms/tangy-forms.queries.ts')
const { recordSyncState } = require('../../../client/src/app/case-management/_services/record-sync-state.ts')

const APP = path.join(__dirname, '../../../client/src/app')
const LIST_SOURCES = ['case-management/form-list/form-list.component.ts', 'case-management/_services/case-management.service.ts']
const VIEWS_ON_INSTALLED_TABLETS = ['responsesByFormId', 'responsesCompleted', 'responsesLockedAndNotUploaded',
  'responsesUnLockedAndNotUploaded', 'responsesLockedAndUploaded', 'responsesUnLockedAndUploaded', 'responsesByLocationId',
  'responsesByYearMonthLocationId', 'responsesByFormIdAndStartDatetime', 'responseByUploadDatetime']

function run(doc) {
  const emitted = []
  const map = new Function('emit', `return (${TangyFormsQueries.responsesUnLockedAndNotUploaded.map})`)((key, value) => emitted.push([key, value]))
  map(doc)
  return emitted
}

const draft = { _id: 'p1', collection: 'TangyFormResponse', form: { id: 'form-program' }, complete: false, tangerineModifiedOn: 100, items: [] }

describe('the Incomplete Forms view', () => {
  it('ADMIT: lists an unfinished response that was already uploaded', () => {
    expect(run({ ...draft, uploadDatetime: 200 })).toEqual([['form-program', true]])
  })

  it('ADMIT: lists an unfinished response never uploaded', () => {
    expect(run(draft)).toEqual([['form-program', true]])
  })

  it('skips a finished response', () => {
    expect(run({ ...draft, complete: true })).toEqual([])
  })

  it('skips a document that is not a response', () => {
    expect(run({ ...draft, collection: 'Other' })).toEqual([])
  })
})

describe('the form lists read only views an installed tablet already has', () => {
  it.each(LIST_SOURCES)('%s', (file) => {
    const used = [...fs.readFileSync(path.join(APP, file), 'utf8').matchAll(/'tangy-form\/([A-Za-z]+)'/g)].map(m => m[1])
    expect(used.length).toBeGreaterThan(0)
    used.forEach(view => expect(VIEWS_ON_INSTALLED_TABLETS).toContain(view))
  })
})

describe('recordSyncState', () => {
  it('uploaded and not changed since: synced, with the upload date', () => {
    expect(recordSyncState({ uploadDatetime: 200, tangerineModifiedOn: 100 })).toEqual({ status: 'synced', syncedOn: 200 })
  })

  it('changed after its upload: unsynced', () => {
    expect(recordSyncState({ uploadDatetime: 100, tangerineModifiedOn: 200 })).toEqual({ status: 'unsynced', syncedOn: null })
  })

  it('never uploaded: unsynced', () => {
    expect(recordSyncState({ tangerineModifiedOn: 100 })).toEqual({ status: 'unsynced', syncedOn: null })
  })
})
