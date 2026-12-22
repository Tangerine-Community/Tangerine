// Sync error classes and set-aside list rules from the client source.
const c = require('../../client/src/app/sync/sync-error-class')

const IMMUTABLE = 'createdBy stamp on an existing record is immutable'

describe('classifySyncError', () => {
  test.each([400, 409, 413])('HTTP %i is refused', status => {
    expect(c.classifySyncError({ status })).toBe('refused')
  })
  test('403 with an account code stops', () => {
    for (const code of c.ACCOUNT_CODES) {
      expect(c.classifySyncError({ status: 403, error: code })).toBe('stop')
    }
    expect(c.ACCOUNT_CODES).toEqual(expect.arrayContaining(['author_not_admitted', 'user_not_admitted',
      'device_credential_required', 'credential_not_for_group', 'user_not_trusted']))
  })
  test('403 account code nested in error.error stops', () => {
    expect(c.classifySyncError({ status: 403, error: { error: 'user_not_trusted' } })).toBe('stop')
  })
  test('other 403 is refused', () => {
    expect(c.classifySyncError({ status: 403, error: 'refused_document' })).toBe('refused')
    expect(c.classifySyncError({ status: 403 })).toBe('refused')
  })
  test.each([429, 500, 502, 503, 504])('HTTP %i is busy', status => {
    expect(c.classifySyncError({ status })).toBe('busy')
  })
  test.each([401, 423, 0])('HTTP %i stops', status => {
    expect(c.classifySyncError({ status })).toBe('stop')
  })
  test('no status stops, timeout is busy', () => {
    expect(c.classifySyncError(new Error('offline'))).toBe('stop')
    expect(c.classifySyncError({ name: 'TimeoutError' })).toBe('busy')
    expect(c.classifySyncError(undefined)).toBe('stop')
  })
  test('per-doc forbidden or unauthorized is refused, other per-doc errors stop', () => {
    expect(c.classifySyncError({ id: 'a', name: 'forbidden' })).toBe('refused')
    expect(c.classifySyncError({ id: 'a', error: 'unauthorized' })).toBe('refused')
    expect(c.classifySyncError({ id: 'a', name: 'conflict' })).toBe('stop')
  })
})

describe('refusalCode', () => {
  test('keeps a short code, never server free text', () => {
    expect(c.refusalCode({ status: 403, error: 'refused_document' })).toBe('refused_document')
    expect(c.refusalCode({ status: 403, error: 'A record cannot be attributed to another user.' })).toBe('403')
    expect(c.refusalCode({ id: 'a', name: 'forbidden', reason: 'free text' })).toBe('forbidden')
    expect(c.refusalCode({ status: 409 })).toBe('409')
  })
})

describe('refusedDocErrors', () => {
  test('lists refused docs, skips immutable-stamp errors, counts the rest', () => {
    const r = c.refusedDocErrors([
      { id: 'a', name: 'forbidden' },
      { id: 'b', name: 'forbidden', reason: IMMUTABLE },
      { id: 'c', name: 'conflict' }
    ])
    expect(r.refused).toEqual([{ id: 'a', reason: 'forbidden' }])
    expect(r.other).toBe(1)
  })
  test('tolerates a missing list', () => {
    expect(c.refusedDocErrors(undefined)).toEqual({ refused: [], other: 0 })
  })
})

describe('set-aside list', () => {
  test('dueForResend: under 3 tries, or the record changed', () => {
    expect(c.dueForResend({ id: 'x', reason: '403', tries: 3, version: '1-a' }, '1-a')).toBe(false)
    expect(c.dueForResend({ id: 'x', reason: '403', tries: 3, version: '1-a' }, '2-b')).toBe(true)
    expect(c.dueForResend({ id: 'x', reason: '403', tries: 2, version: '1-a' }, '1-a')).toBe(true)
  })
  test('dueForResend treats missing tries as 0', () => {
    expect(c.dueForResend({ id: 'x', reason: '403' }, undefined)).toBe(true)
  })
  test('recordRefusals adds, then bumps tries and stores the version', () => {
    let list = c.recordRefusals([], [{ id: 'x', reason: 'forbidden', version: '1-a' }])
    expect(list).toEqual([{ id: 'x', reason: 'forbidden', tries: 1, version: '1-a' }])
    list = c.recordRefusals(list, [{ id: 'x', reason: '409', version: '1-a' }])
    expect(list).toEqual([{ id: 'x', reason: '409', tries: 2, version: '1-a' }])
  })
  test('recordRefusals counts an old entry with no tries from 0', () => {
    expect(c.recordRefusals([{ id: 'x', reason: '403' }], [{ id: 'x', reason: '403' }])[0].tries).toBe(1)
  })
  test('a record changed after 3 tries starts its count again', () => {
    const list = c.recordRefusals([{ id: 'x', reason: '403', tries: 3, version: '1-a' }], [{ id: 'x', reason: '403', version: '2-b' }])
    expect(list[0].tries).toBe(1)
  })
  test('dropIds removes accepted ids', () => {
    expect(c.dropIds([{ id: 'a', reason: '1' }, { id: 'b', reason: '1' }], ['a'])).toEqual([{ id: 'b', reason: '1' }])
  })
  test('pruneSetAside drops ids with no live doc', () => {
    expect(c.pruneSetAside([{ id: 'a', reason: '1' }, { id: 'b', reason: '1' }], new Set(['b']))).toEqual([{ id: 'b', reason: '1' }])
  })
  test('resetTries sets every count to 0', () => {
    expect(c.resetTries([{ id: 'a', reason: '1', tries: 3, version: '1-a' }])).toEqual([{ id: 'a', reason: '1', tries: 0, version: '1-a' }])
  })
})

describe('editVersion', () => {
  test('is lastModified, which the upload stamp and its rollback do not change', () => {
    expect(c.editVersion({ _rev: '5-z', lastModified: 1700000000000 })).toBe('1700000000000')
  })
  test('falls back to _rev, and to undefined for no record', () => {
    expect(c.editVersion({ _rev: '2-b' })).toBe('2-b')
    expect(c.editVersion(undefined)).toBe(undefined)
  })
})

describe('PouchDB per-document errors (they carry a status too)', () => {
  test('forbidden and unauthorized are refused, with the error name as code', () => {
    const forbidden = { id: 'a', status: 403, name: 'forbidden', error: true, reason: 'A record cannot be attributed to another user.' }
    const unauthorized = { id: 'b', status: 401, name: 'unauthorized', error: true }
    expect(c.classifySyncError(forbidden)).toBe('refused')
    expect(c.classifySyncError(unauthorized)).toBe('refused')
    expect(c.refusalCode(forbidden)).toBe('forbidden')
    expect(c.refusedDocErrors([forbidden, unauthorized]).refused.map(r => r.id)).toEqual(['a', 'b'])
  })
})

describe('idsToResend', () => {
  test('only records set aside before this sync, and only when due', () => {
    const list = [
      { id: 'old', reason: 'forbidden', tries: 1, version: '1' },
      { id: 'tired', reason: 'forbidden', tries: 3, version: '1' },
      { id: 'new', reason: 'forbidden', tries: 1, version: '1' }
    ]
    const versions = new Map([['old', '1'], ['tired', '1'], ['new', '1']])
    expect(c.idsToResend(list, versions, new Set(['old', 'tired']))).toEqual(['old'])
  })
})
