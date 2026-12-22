const { SYNC_MODES, scopeKey, nextScope } = require('./teacher-scope')

const path = (school) => [
  { level: 'Region', value: 'R1', label: 'Region 1' },
  { level: 'School', value: school, label: `School ${school}` }
]
const entry = (school, direction = 'up', collectedAt = direction === 'both') =>
  ({ locationListId: 'locs', path: path(school), direction, subtree: true, collectedAt })

describe('nextScope -- the one rule for a person\'s schools and sync direction', () => {
  it('offers exactly the three modes', () => {
    expect(SYNC_MODES).toEqual(['default', 'assignment', 'location'])
  })

  it('keys an entry by its leaf', () => {
    expect(scopeKey(entry('S1'))).toBe('S1')
  })

  it("no existing scope, default: one 'up' entry per file school, changed, no re-download", () => {
    const next = nextScope({ existing: [], fileEntries: [entry('S1'), entry('S2')] })
    expect(next.scope).toEqual([entry('S1'), entry('S2')])
    expect(next).toMatchObject({ changed: true, redownload: false, added: ['School S1', 'School S2'], removed: [] })
  })

  it("default, same school as an existing 'both' entry: scope is the existing one, nothing changes", () => {
    const existing = [entry('S1', 'both')]
    const next = nextScope({ existing, fileEntries: [entry('S1')] })
    expect(next.scope).toEqual(existing)
    expect(next).toMatchObject({ changed: false, redownload: false, added: [], removed: [] })
  })

  it('default, replace, a different school: the old school goes, the new one is up (finding 79)', () => {
    const next = nextScope({ existing: [entry('S1')], fileEntries: [entry('S2')] })
    expect(next.scope).toEqual([entry('S2')])
    expect(next).toMatchObject({ changed: true, removed: ['School S1'], added: ['School S2'], redownload: false })
  })

  it("default, replace, existing S1 + S2 'both', file S1: only S1 stays, and the tablet re-downloads", () => {
    const next = nextScope({ existing: [entry('S1', 'both'), entry('S2', 'both')], fileEntries: [entry('S1')] })
    expect(next.scope).toEqual([entry('S1', 'both')])
    expect(next).toMatchObject({ changed: true, redownload: true, removed: ['School S2'] })
  })

  it("default, Add locations, existing S1 'both', file S2: S1 keeps 'both', S2 is 'up', no re-download", () => {
    const next = nextScope({ existing: [entry('S1', 'both')], fileEntries: [entry('S2')], addLocations: true })
    expect(next.scope).toEqual([entry('S1', 'both'), entry('S2')])
    expect(next).toMatchObject({ changed: true, redownload: false, added: ['School S2'], removed: [] })
  })

  it("location mode: every entry 'both' with collectedAt; re-download when it was 'up'", () => {
    const next = nextScope({ existing: [entry('S1')], fileEntries: [entry('S1'), entry('S2')], syncMode: 'location' })
    expect(next.scope).toEqual([entry('S1', 'both', true), entry('S2', 'both', true)])
    expect(next).toMatchObject({ changed: true, redownload: true })
  })

  it("location mode on an existing 'both' entry WITHOUT collectedAt: the pull selector changes, so it re-downloads", () => {
    const next = nextScope({ existing: [entry('S1', 'both', false)], fileEntries: [entry('S1')], syncMode: 'location' })
    expect(next.scope).toEqual([entry('S1', 'both', true)])
    expect(next).toMatchObject({ changed: true, redownload: true })
  })

  it("assignment mode on an existing 'both' scope: every entry 'up', re-download", () => {
    const next = nextScope({ existing: [entry('S1', 'both')], fileEntries: [entry('S1')], syncMode: 'assignment' })
    expect(next.scope).toEqual([entry('S1')])
    expect(next).toMatchObject({ changed: true, redownload: true })
  })

  it('no school in the file: the existing scope, unchanged', () => {
    const existing = [entry('S1', 'both')]
    expect(nextScope({ existing, fileEntries: [] })).toEqual({ scope: existing, changed: false, added: [], removed: [], redownload: false })
  })

  it('drops a malformed stored entry before comparing (finding 100)', () => {
    const malformed = { path: [{ level: 'School' }], direction: 'both' }
    const next = nextScope({ existing: [entry('S1'), malformed], fileEntries: [entry('S1')] })
    expect(next.scope).toEqual([entry('S1')])
    expect(next.changed).toBe(false)
  })

  it('ignores a malformed file entry: it never replaces, and never wipes, a stored scope', () => {
    const existing = [entry('S1', 'both')]
    const broken = { path: [{ label: 'no level, no value' }], direction: 'up' }
    expect(nextScope({ existing, fileEntries: [broken] })).toEqual({ scope: existing, changed: false, added: [], removed: [], redownload: false })
  })

  it('a school twice in the file counts once', () => {
    expect(nextScope({ existing: [], fileEntries: [entry('S1'), entry('S1')] }).scope).toEqual([entry('S1')])
  })

  it('is idempotent: run again on its own output with the same file, nothing changes', () => {
    for (const args of [
      { syncMode: 'default', addLocations: false },
      { syncMode: 'location', addLocations: true },
      { syncMode: 'assignment', addLocations: false }
    ]) {
      const first = nextScope(Object.assign({ existing: [entry('S1', 'both')], fileEntries: [entry('S2'), entry('S3')] }, args))
      const second = nextScope(Object.assign({ existing: first.scope, fileEntries: [entry('S2'), entry('S3')] }, args))
      expect(second.changed).toBe(false)
      expect(second.redownload).toBe(false)
    }
  })
})
