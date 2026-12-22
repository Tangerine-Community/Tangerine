/**
 * canRedownload decides whether the "Re-download all records" button shows on the improved-sync records
 * screen (client/src/app/core/sync-records/can-redownload.ts). Display only; the server still refuses
 * untrusted pulls. ts-jest imports the client TS directly.
 */
const { canRedownload } = require('../../../client/src/app/core/sync-records/can-redownload.ts')

describe('canRedownload', () => {

  it('shows in a two-way group', () => {
    expect(canRedownload(true, '2-way', undefined)).toBe(true)
    expect(canRedownload(true, '2-way', false)).toBe(true)
  })

  it('shows in an upload-only group to a user with + own records', () => {
    expect(canRedownload(true, '1-way', true)).toBe(true)
  })

  it('hides in an upload-only group from a user without + own records', () => {
    expect(canRedownload(true, '1-way', false)).toBe(false)
  })

  it('hides in an upload-only group before any credential says what the user has', () => {
    expect(canRedownload(true, '1-way', undefined)).toBe(false)
  })

  it('hides on a legacy (not improved) group whatever the user has', () => {
    expect(canRedownload(false, '2-way', true)).toBe(false)
    expect(canRedownload(false, '1-way', true)).toBe(false)
  })
})
