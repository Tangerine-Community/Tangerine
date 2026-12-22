const { mergeLocationList, CODE } = require('./location-merge')
const { flatten } = require('./loc-tree')

const LEVELS = ['Region', 'District', 'School']

/** An empty three-level list, as a fresh group has. */
const emptyList = () => ({
  id: 'location-list',
  name: 'Location List',
  locationsLevels: [...LEVELS],
  locations: {}
})

const row = (over = {}) => Object.assign({
  sourcedId: '', status: 'active', name: '', type: '', parentSourcedId: '', metadata: {}
}, over)

const NAIROBI = row({ sourcedId: 'R1', name: 'Nairobi', type: 'Region' })
const WESTLANDS = row({ sourcedId: 'D1', name: 'Westlands', type: 'District', parentSourcedId: 'R1' })
const HILLCREST = row({ sourcedId: 'S1', name: 'Hillcrest Primary', type: 'School', parentSourcedId: 'D1' })

const flatOf = list => flatten(list).locations
// A row's node is found by the code it was imported with, whether that ended up as the node's own id
// (the normal case now) or as a sisId alias (when the code could not be an id).
const find = (list, sourcedId) => flatOf(list).find(n => n.sisId === sourcedId || n.id === sourcedId)

describe('mergeLocationList', () => {
  describe('creating', () => {
    it('builds a hierarchy from rows in dependency order', () => {
      const { locationList, report, changed } = mergeLocationList({
        locationList: emptyList(),
        rows: [NAIROBI, WESTLANDS, HILLCREST]
      })

      expect(report.created).toBe(3)
      expect(report.errors).toEqual([])
      expect(changed).toBe(true)

      const region = find(locationList, 'R1')
      const district = find(locationList, 'D1')
      const school = find(locationList, 'S1')
      expect(region.parent).toBe('root')
      expect(district.parent).toBe(region.id)
      expect(school.parent).toBe(district.id)
      expect(school.level).toBe('School')
    })

    it('accepts rows in any order, parents first is derived not required', () => {
      const { locationList, report } = mergeLocationList({
        locationList: emptyList(),
        rows: [HILLCREST, WESTLANDS, NAIROBI]
      })

      expect(report.created).toBe(3)
      expect(report.errors).toEqual([])
      expect(find(locationList, 'S1').parent).toBe(find(locationList, 'D1').id)
    })

    it('generates ids deterministically, so a half-finished run does not duplicate on retry', () => {
      const first = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI, WESTLANDS] })
      const second = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI, WESTLANDS] })

      expect(find(first.locationList, 'R1').id).toBe(find(second.locationList, 'R1').id)
      expect(find(first.locationList, 'D1').id).toBe(find(second.locationList, 'D1').id)
    })

    it('writes mapped columns into metadata, leaving the node\'s own six keys alone', () => {
      const { locationList } = mergeLocationList({
        locationList: emptyList(),
        rows: [row({
          sourcedId: 'R1',
          name: 'Nairobi',
          type: 'Region',
          identifier: 'EMIS-77',
          metadata: { emisCode: 'C-1', gpsLat: -1.28, id: 'HACK', parent: 'HACK', children: 'HACK' }
        })]
      })

      const node = find(locationList, 'R1')
      expect(node.metadata).toMatchObject({ emisCode: 'C-1', gpsLat: -1.28, identifier: 'EMIS-77' })
      // A ministry column may legitimately be called `id` or `parent`. Inside metadata it is harmless,
      // which is the point of putting it there rather than beside the structural keys.
      expect(node.metadata.id).toBe('HACK')
      expect(node.id).toBe('R1')
      expect(node.parent).toBe('root')
      expect(node.children).toEqual({})
      expect(Object.keys(node).sort()).toEqual(['children', 'descendantsCount', 'id', 'label', 'level', 'metadata', 'parent'])
    })
  })

  describe('idempotency', () => {
    it('reports everything unchanged on a second identical run', () => {
      const first = mergeLocationList({
        locationList: emptyList(),
        rows: [NAIROBI, WESTLANDS, HILLCREST]
      })
      const second = mergeLocationList({
        locationList: first.locationList,
        rows: [NAIROBI, WESTLANDS, HILLCREST]
      })

      expect(second.report.created).toBe(0)
      expect(second.report.updated).toBe(0)
      expect(second.report.unchanged).toBe(3)
      expect(second.report.errors).toEqual([])
      expect(second.changed).toBe(false)
    })

    it('does not mutate the list it was given', () => {
      const list = emptyList()
      const snapshot = JSON.stringify(list)
      mergeLocationList({ locationList: list, rows: [NAIROBI] })
      expect(JSON.stringify(list)).toBe(snapshot)
    })
  })

  describe('matching', () => {
    it('matches on sisId even when the label changed, and updates the label', () => {
      const first = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI] })
      const renamed = mergeLocationList({
        locationList: first.locationList,
        rows: [row({ sourcedId: 'R1', name: 'Nairobi County', type: 'Region' })]
      })

      expect(renamed.report.updated).toBe(1)
      expect(renamed.report.created).toBe(0)
      expect(find(renamed.locationList, 'R1').label).toBe('Nairobi County')
      expect(flatOf(renamed.locationList)).toHaveLength(1)
    })

    // The rule the operator set, and the reason it is right: an import addressed a place by a
    // DIFFERENT identifier, so it is a different place. Rewriting the existing node instead would mean
    // an import silently editing a record it was never pointed at, on the strength of a name match.
    it('does NOT adopt an existing node by name -- a distinct id is a distinct place', () => {
      const handBuilt = emptyList()
      handBuilt.locations = {
        abc12345: {
          id: 'abc12345', label: 'Nairobi', level: 'Region', parent: 'root', children: {}
        }
      }

      const { locationList, report } = mergeLocationList({
        locationList: handBuilt,
        rows: [NAIROBI]
      })

      expect(report.created).toBe(1)
      expect(report.updated).toBe(0)
      expect(flatOf(locationList)).toHaveLength(2)
      // The original is untouched; the operator is told the two look like the same place.
      expect(find(locationList, 'abc12345').label).toBe('Nairobi')
      const warning = report.warnings.find(w => w.code === 'POSSIBLE_DUPLICATE')
      expect(warning.message).toContain('id abc12345')
      expect(warning.message).toContain('re-import under the id it already has')
    })

    it('matches labels case- and whitespace-insensitively', () => {
      const first = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI] })
      const again = mergeLocationList({
        locationList: first.locationList,
        rows: [row({ sourcedId: 'R1', name: '  nairobi  ', type: 'region' })]
      })
      expect(again.report.created).toBe(0)
      expect(flatOf(again.locationList)).toHaveLength(1)
    })
  })

  describe('a node that moved', () => {
    it('reports PARENT_MISMATCH and leaves the node where it is', () => {
      const seeded = mergeLocationList({
        locationList: emptyList(),
        rows: [NAIROBI, row({ sourcedId: 'R2', name: 'Coast', type: 'Region' }), WESTLANDS]
      })
      const districtId = find(seeded.locationList, 'D1').id
      const originalParent = find(seeded.locationList, 'D1').parent

      const moved = mergeLocationList({
        locationList: seeded.locationList,
        rows: [row({ sourcedId: 'D1', name: 'Westlands', type: 'District', parentSourcedId: 'R2' })]
      })

      expect(moved.report.errors).toHaveLength(1)
      expect(moved.report.errors[0].code).toBe(CODE.PARENT_MISMATCH)
      expect(moved.report.updated).toBe(0)
      const after = find(moved.locationList, 'D1')
      expect(after.id).toBe(districtId)
      expect(after.parent).toBe(originalParent)
    })
  })

  describe('tobedeleted', () => {
    it('deactivates instead of removing', () => {
      const seeded = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI, WESTLANDS] })
      const removed = mergeLocationList({
        locationList: seeded.locationList,
        rows: [row({ sourcedId: 'D1', name: 'Westlands', type: 'District', parentSourcedId: 'R1', status: 'tobedeleted' })]
      })

      expect(removed.report.updated).toBe(1)
      const node = find(removed.locationList, 'D1')
      expect(node).toBeDefined()
      expect(node.inactive).toBe(true)
      expect(flatOf(removed.locationList)).toHaveLength(2)
    })

    it('is unchanged when the node is already inactive', () => {
      const seeded = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI] })
      const del = row({ sourcedId: 'R1', name: 'Nairobi', type: 'Region', status: 'tobedeleted' })
      const once = mergeLocationList({ locationList: seeded.locationList, rows: [del] })
      const twice = mergeLocationList({ locationList: once.locationList, rows: [del] })

      expect(twice.report.unchanged).toBe(1)
      expect(twice.report.warnings[0].code).toBe(CODE.ALREADY_INACTIVE)
      expect(twice.changed).toBe(false)
    })

    it('warns and skips when there is nothing to deactivate', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [row({ sourcedId: 'R9', name: 'Nowhere', type: 'Region', status: 'tobedeleted' })]
      })
      expect(report.skipped).toBe(1)
      expect(report.warnings[0].code).toBe(CODE.NOT_FOUND_FOR_REMOVAL)
    })

    it('a later active row revives a deactivated node', () => {
      const seeded = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI] })
      const deleted = mergeLocationList({
        locationList: seeded.locationList,
        rows: [row({ sourcedId: 'R1', name: 'Nairobi', type: 'Region', status: 'tobedeleted' })]
      })
      const revived = mergeLocationList({ locationList: deleted.locationList, rows: [NAIROBI] })

      expect(revived.report.updated).toBe(1)
      expect(find(revived.locationList, 'R1').inactive).toBeUndefined()
    })

    it('a row with NO status leaves a deactivated node deactivated (status only when mapped, 2026-11-02)', () => {
      const seeded = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI] })
      const deleted = mergeLocationList({
        locationList: seeded.locationList,
        rows: [row({ sourcedId: 'R1', name: 'Nairobi', type: 'Region', status: 'tobedeleted' })]
      })
      const noStatus = Object.assign({}, NAIROBI)
      delete noStatus.status
      const again = mergeLocationList({ locationList: deleted.locationList, rows: [noStatus] })

      expect(again.report.unchanged).toBe(1)
      expect(find(again.locationList, 'R1').inactive).toBe(true)
      // ADMIT: a blank cell in a mapped Status column is a statement, and it means active.
      const blank = mergeLocationList({ locationList: deleted.locationList, rows: [row({ sourcedId: 'R1', name: 'Nairobi', type: 'Region', status: '' })] })
      expect(find(blank.locationList, 'R1').inactive).toBeUndefined()
    })
  })

  describe('rejecting bad rows', () => {
    it('rejects an unknown level', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [row({ sourcedId: 'X1', name: 'Somewhere', type: 'Province' })]
      })
      expect(report.errors[0].code).toBe(CODE.UNKNOWN_LEVEL)
      expect(report.errors[0].field).toBe('type')
    })

    it('rejects a missing sourcedId', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [row({ name: 'Nameless', type: 'Region' })]
      })
      expect(report.errors[0].code).toBe(CODE.MISSING_SOURCED_ID)
    })

    it('rejects a missing name', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [row({ sourcedId: 'R1', type: 'Region' })]
      })
      expect(report.errors[0].code).toBe(CODE.MISSING_NAME)
    })

    it('rejects a child whose parent is nowhere', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [row({ sourcedId: 'D9', name: 'Orphan', type: 'District', parentSourcedId: 'R404' })]
      })
      expect(report.errors[0].code).toBe(CODE.PARENT_NOT_FOUND)
    })

    it('rejects a parent on a top-level row', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [row({ sourcedId: 'R1', name: 'Nairobi', type: 'Region', parentSourcedId: 'WORLD' })]
      })
      expect(report.errors[0].code).toBe(CODE.PARENT_LEVEL_INVALID)
    })

    it('rejects the same sourcedId twice in one batch', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [NAIROBI, row({ sourcedId: 'R1', name: 'Nairobi Again', type: 'Region' })]
      })
      expect(report.created).toBe(1)
      expect(report.errors[0].code).toBe(CODE.DUPLICATE_ROW)
    })

    it('keeps a cycle rather than dropping it, so it is reported', () => {
      const { report } = mergeLocationList({
        locationList: emptyList(),
        rows: [
          row({ sourcedId: 'A', name: 'A', type: 'District', parentSourcedId: 'B' }),
          row({ sourcedId: 'B', name: 'B', type: 'District', parentSourcedId: 'A' })
        ]
      })
      expect(report.errors).toHaveLength(2)
    })
  })

  describe('the report reconciles', () => {
    // This is the guard that stops a row being silently lost. Every mixed batch must account for
    // exactly as many rows as it was handed.
    it('accounts for every row in a batch of mixed outcomes', () => {
      const seeded = mergeLocationList({ locationList: emptyList(), rows: [NAIROBI] })
      const rows = [
        NAIROBI,                                                                        // unchanged
        row({ sourcedId: 'R2', name: 'Coast', type: 'Region' }),                        // created
        row({ sourcedId: 'R1', name: 'Nairobi County', type: 'Region' }),               // duplicate -> error
        row({ sourcedId: 'R9', name: 'Gone', type: 'Region', status: 'tobedeleted' }),   // skipped
        row({ sourcedId: 'X', name: 'Bad', type: 'Galaxy' })                            // error
      ]
      const { report } = mergeLocationList({ locationList: seeded.locationList, rows })

      const accounted = report.created + report.updated + report.unchanged + report.skipped + report.errors.length
      expect(accounted).toBe(rows.length)
    })

    it('throws if it ever fails to account for a row', () => {
      // Guard the guard: report.finalize is what catches an importer bug, so prove it bites.
      const { createReport, finalize } = require('./report')
      expect(() => finalize(createReport(), 3)).toThrow(/does not reconcile/)
    })
  })

  describe('descendant counts', () => {
    it('recomputes counts after a merge', () => {
      const { locationList } = mergeLocationList({
        locationList: emptyList(),
        rows: [
          NAIROBI, WESTLANDS, HILLCREST,
          row({ sourcedId: 'S2', name: 'Riverside Primary', type: 'School', parentSourcedId: 'D1' })
        ]
      })

      expect(find(locationList, 'S1').descendantsCount).toBe(0)
      expect(find(locationList, 'D1').descendantsCount).toBe(2)
      expect(find(locationList, 'R1').descendantsCount).toBe(2)
    })
  })

  describe('empty input', () => {
    it('is a no-op that still reconciles', () => {
      const list = emptyList()
      const { report, changed } = mergeLocationList({ locationList: list, rows: [] })
      expect(changed).toBe(false)
      expect(report.created).toBe(0)
      expect(report.errors).toEqual([])
    })
  })
})

/**
 * A sourcedId that is the node's own `id` (older lists carry the SIS code as id, no `sisId`);
 * must resolve, or the GET-then-POST round trip breaks.
 */
describe('sourcedId falls back to the node id', () => {
  const listWithLegacyIds = () => ({
    id: 'location-list',
    name: 'Locations',
    locationsLevels: ['Region', 'District', 'Shehia', 'School'],
    locations: {
      TZ54: {
        id: 'TZ54', label: 'Kaskazini Unguja', level: 'Region', parent: 'root',
        children: {
          TZ540112: {
            id: 'TZ540112', label: 'Wete', level: 'District', parent: 'TZ54',
            children: {
              TZ5401122151: {
                id: 'TZ5401122151', label: 'Shengejuu', level: 'Shehia', parent: 'TZ540112', children: {}
              }
            }
          }
        }
      }
    },
    metadata: {}
  })

  it('resolves a parent named by its node id when no sisId exists', () => {
    const { report, locationList } = mergeLocationList({
      locationList: listWithLegacyIds(),
      rows: [{ sourcedId: 'SKMMS196', name: 'Shengejuu Primary', type: 'School', parentSourcedId: 'TZ5401122151' }]
    })
    expect(report.errors).toEqual([])
    expect(report.created).toBe(1)
    const flat = require('./loc-tree').flatten(locationList)
    const school = flat.locations.find(n => n.label === 'Shengejuu Primary')
    expect(school.parent).toBe('TZ5401122151')
  })

  it('matches an EXISTING node by its own id, so a re-run is unchanged rather than duplicated', () => {
    const { report } = mergeLocationList({
      locationList: listWithLegacyIds(),
      rows: [{ sourcedId: 'TZ5401122151', name: 'Shengejuu', type: 'Shehia', parentSourcedId: 'TZ540112' }]
    })
    expect(report.errors).toEqual([])
    expect(report.created).toBe(0)
    expect(report.unchanged).toBe(1)
  })

  it('still reports a genuinely unknown parent', () => {
    const { report } = mergeLocationList({
      locationList: listWithLegacyIds(),
      rows: [{ sourcedId: 'SK1', name: 'Nowhere Primary', type: 'School', parentSourcedId: 'NOSUCHSHEHIA' }]
    })
    expect(report.errors).toHaveLength(1)
    expect(report.errors[0].code).toBe('PARENT_NOT_FOUND')
  })

  it('prefers an explicit sisId over an incidental id collision', () => {
    const list = listWithLegacyIds()
    // A second shehia whose sisId is another shehia's id. The alias must win.
    list.locations.TZ54.children.TZ540112.children.other = {
      id: 'other', label: 'Elsewhere', level: 'Shehia', parent: 'TZ540112', sisId: 'TZ5401122151', children: {}
    }
    const { report, locationList } = mergeLocationList({
      locationList: list,
      rows: [{ sourcedId: 'SK2', name: 'Aliased Primary', type: 'School', parentSourcedId: 'TZ5401122151' }]
    })
    expect(report.errors).toEqual([])
    const flat = require('./loc-tree').flatten(locationList)
    expect(flat.locations.find(n => n.label === 'Aliased Primary').parent).toBe('other')
  })

  describe('checking the level a file claims to be', () => {
    const list = () => ({
      id: 'location-list',
      name: 'Locations',
      locationsLevels: ['Region', 'District', 'Shehia', 'School'],
      locations: {
        TZ54: {
          id: 'TZ54', label: 'Kaskazini Unguja', level: 'Region', parent: 'root',
          children: {
            TZ540112: {
              id: 'TZ540112', label: 'Wete', level: 'District', parent: 'TZ54',
              children: {
                TZ5401122151: { id: 'TZ5401122151', label: 'Shengejuu', level: 'Shehia', parent: 'TZ540112', children: {} }
              }
            }
          }
        }
      },
      metadata: {}
    })

    // The dangerous case: a file of schools declared as Shehias would otherwise report '2 new' and
    // create two bogus shehias, indistinguishable from a correct import.
    it('refuses rows whose parent is at the wrong level, and names the level they really are', () => {
      const { report, changed } = mergeLocationList({
        locationList: list(),
        rows: [
          { sourcedId: 'SK1', name: 'Shengejuu Primary', type: 'Shehia', parentSourcedId: 'TZ5401122151' },
          { sourcedId: 'SK2', name: 'Kojani Primary', type: 'Shehia', parentSourcedId: 'TZ5401122151' }
        ]
      })
      expect(report.errors).toHaveLength(2)
      expect(report.errors.map(e => e.code)).toEqual(['LEVEL_LIKELY_WRONG', 'LEVEL_LIKELY_WRONG'])
      expect(report.errors[0].message).toContain('is a Shehia in this list, not a District')
      expect(report.errors[0].message).toContain('they would be School')
      expect(report.created).toBe(0)
      expect(changed).toBe(false)
    })

    it('summarises the wrong level once for the batch', () => {
      const { report } = mergeLocationList({
        locationList: list(),
        rows: [{ sourcedId: 'SK1', name: 'A', type: 'Shehia', parentSourcedId: 'TZ5401122151' }]
      })
      const summary = report.warnings.find(w => w.code === 'LEVEL_LIKELY_WRONG' && w.rowIndex === undefined)
      expect(summary).toBeDefined()
      expect(summary.message).toContain('1 of 1 rows point at a Shehia')
      expect(summary.message).toContain('they are School')
    })

    it('keeps saying PARENT_NOT_FOUND when the id is nowhere at all', () => {
      const { report } = mergeLocationList({
        locationList: list(),
        rows: [{ sourcedId: 'SK1', name: 'A', type: 'School', parentSourcedId: 'NOSUCH' }]
      })
      expect(report.errors[0].code).toBe('PARENT_NOT_FOUND')
    })

    it('refuses one id claimed at two levels in the same batch', () => {
      const { report } = mergeLocationList({
        locationList: list(),
        rows: [
          { sourcedId: 'DUP', name: 'Mjini', type: 'Shehia', parentSourcedId: 'TZ540112' },
          { sourcedId: 'DUP', name: 'Mjini Primary', type: 'School', parentSourcedId: 'DUP' }
        ]
      })
      const error = report.errors.find(e => e.code === 'CROSS_LEVEL_DUPLICATE')
      expect(error).toBeDefined()
      expect(error.message).toContain('as a Shehia as well as a School')
    })

    it('warns when a row id also names a place at another level', () => {
      const withCollision = list()
      withCollision.locations.TZ54.children.TZ540112.children.TZ5401122151.children = {
        TZ540112: { id: 'sk-x', label: 'Wete Primary', level: 'School', parent: 'TZ5401122151', sisId: 'TZ540112', children: {} }
      }
      const { report } = mergeLocationList({
        locationList: withCollision,
        rows: [{ sourcedId: 'TZ540112', name: 'Wete', type: 'District', parentSourcedId: 'TZ54' }]
      })
      expect(report.errors).toEqual([])
      expect(report.warnings.some(w => w.code === 'AMBIGUOUS_SOURCED_ID')).toBe(true)
      expect(report.unchanged).toBe(1)
    })

    it('reports ids the stored list already reuses across levels, once, before any row', () => {
      const withCollision = list()
      withCollision.locations.TZ54.children.TZ540112.children.TZ5401122151.children = {
        'sk-x': { id: 'sk-x', label: 'Wete Primary', level: 'School', parent: 'TZ5401122151', sisId: 'TZ540112', children: {} }
      }
      const { report } = mergeLocationList({ locationList: withCollision, rows: [] })
      const warning = report.warnings.find(w => w.code === 'LIST_DUPLICATE_SOURCED_ID')
      expect(warning).toBeDefined()
      expect(warning.value).toBe('TZ540112')
      expect(warning.message).toContain('District, School')
    })

    it('warns when a row is placed under an inactive parent', () => {
      const withInactive = list()
      withInactive.locations.TZ54.children.TZ540112.children.TZ5401122151.inactive = true
      const { report } = mergeLocationList({
        locationList: withInactive,
        rows: [{ sourcedId: 'SK1', name: 'Shengejuu Primary', type: 'School', parentSourcedId: 'TZ5401122151' }]
      })
      expect(report.created).toBe(1)
      expect(report.warnings.some(w => w.code === 'PARENT_INACTIVE')).toBe(true)
    })
  })
})

describe('what would change', () => {
  const list = () => ({
    id: 'location-list', name: 'Locations',
    locationsLevels: ['District', 'Shehia', 'School'],
    locations: {
      D1: {
        id: 'D1', label: 'Wete', level: 'District', parent: 'root',
        children: {
          SH1: {
            id: 'SH1', label: 'MKOKOTONI', level: 'Shehia', parent: 'D1',
            children: {
              SKMS149: { id: 'SKMS149', label: 'MKOKOTONI', level: 'School', parent: 'SH1', children: {} }
            }
          }
        }
      }
    },
    metadata: {}
  })

  // The user's real case: same ministry code, expanded name. Counts alone said 'already correct'
  // when the Name column was mis-mapped, and there was no way to see it.
  it('reports label: old -> new for a rename, with the parent named', () => {
    const { report } = mergeLocationList({
      locationList: list(),
      rows: [{ sourcedId: 'SKMS149', name: 'MKOKOTONI PRIMARY', type: 'School', parentSourcedId: 'SH1', _sourceLine: 7 }]
    })
    expect(report.updated).toBe(1)
    expect(report.diffCount).toBe(1)
    const diff = report.diffs[0]
    expect(diff).toMatchObject({ kind: 'updated', level: 'School', name: 'MKOKOTONI PRIMARY', parentLabel: 'MKOKOTONI', sourceLine: 7 })
    expect(diff.changes).toEqual([{ field: 'label', from: 'MKOKOTONI', to: 'MKOKOTONI PRIMARY' }])
  })

  // Owner, 2026-11-13: re-importing a group's own export must change nothing. The export trims each name,
  // so a stored label with stray spaces ("KILINDI ") came back as a rename and was written.
  it('a name that differs only by surrounding spaces is not a change, and the stored label is kept', () => {
    const stored = list()
    stored.locations.D1.children.SH1.children.SKMS149.label = ' MKOKOTONI  '
    const { locationList, report, changed } = mergeLocationList({
      locationList: stored,
      rows: [{ sourcedId: 'SKMS149', name: 'MKOKOTONI', type: 'School', parentSourcedId: 'SH1' }]
    })
    expect(report.unchanged).toBe(1)
    expect(report.updated).toBe(0)
    expect(report.diffCount).toBe(0)
    expect(changed).toBe(false)
    expect(find(locationList, 'SKMS149').label).toBe(' MKOKOTONI  ')
  })

  it('includes mapped metadata in the same diff, so nothing changes invisibly', () => {
    const { report } = mergeLocationList({
      locationList: list(),
      rows: [{
        sourcedId: 'SKMS149', name: 'MKOKOTONI PRIMARY', type: 'School', parentSourcedId: 'SH1',
        metadata: { ownership: 'Government' }
      }]
    })
    const fields = report.diffs[0].changes.map(c => c.field).sort()
    expect(fields).toEqual(['label', 'metadata.ownership'])
    const added = report.diffs[0].changes.find(c => c.field === 'metadata.ownership')
    expect(added).toEqual({ field: 'metadata.ownership', from: undefined, to: 'Government' })
  })

  it('records a creation without pretending fields changed', () => {
    const { report } = mergeLocationList({
      locationList: list(),
      rows: [{ sourcedId: 'SKNEW', name: 'Kojani Primary', type: 'School', parentSourcedId: 'SH1' }]
    })
    expect(report.diffs[0]).toMatchObject({ kind: 'created', name: 'Kojani Primary', sourcedId: 'SKNEW' })
    expect(report.diffs[0].changes).toEqual([])
  })

  it('says nothing when nothing changes -- the absence is the signal', () => {
    const { report } = mergeLocationList({
      locationList: list(),
      rows: [{ sourcedId: 'SKMS149', name: 'MKOKOTONI', type: 'School', parentSourcedId: 'SH1' }]
    })
    expect(report.unchanged).toBe(1)
    expect(report.diffs).toEqual([])
    expect(report.diffCount).toBe(0)
  })

  it('counts every change but caps how many it ships', () => {
    const { MAX_DIFFS } = require('./report')
    const big = list()
    const shehia = big.locations.D1.children.SH1
    for (let i = 0; i < MAX_DIFFS + 5; i++) {
      shehia.children['S' + i] = { id: 'S' + i, label: 'OLD ' + i, level: 'School', parent: 'SH1', children: {} }
    }
    const rows = []
    for (let i = 0; i < MAX_DIFFS + 5; i++) {
      rows.push({ sourcedId: 'S' + i, name: 'NEW ' + i, type: 'School', parentSourcedId: 'SH1' })
    }
    const { report } = mergeLocationList({ locationList: big, rows })
    expect(report.diffCount).toBe(MAX_DIFFS + 5)
    expect(report.diffs).toHaveLength(MAX_DIFFS)
  })
})

describe('the id the operator supplied is the id the list gets', () => {
  const wete = () => ({
    id: 'location-list', name: 'Locations',
    locationsLevels: ['District', 'Shehia', 'School'],
    locations: {
      TZ540112: {
        id: 'TZ540112', label: 'WETE', level: 'District', parent: 'root',
        children: {
          SHBOPWE: {
            id: 'SHBOPWE', label: 'BOPWE', level: 'Shehia', parent: 'TZ540112',
            children: {
              SKMMS265: { id: 'SKMMS265', label: 'BOPWE', level: 'School', parent: 'SHBOPWE', children: {} }
            }
          }
        }
      }
    },
    metadata: {}
  })

  const school = (over = {}) => Object.assign(
    { sourcedId: 'SKNEW1', name: 'Kojani Primary', type: 'School', parentSourcedId: 'SHBOPWE' }, over)

  it('uses the ministry code AS the node id, so the editor shows it', () => {
    const { locationList, report } = mergeLocationList({ locationList: wete(), rows: [school()] })
    expect(report.created).toBe(1)
    const node = flatOf(locationList).find(n => n.label === 'Kojani Primary')
    expect(node.id).toBe('SKNEW1')
    // No alias, because there is nothing to alias -- one identifier, visible in the list UI.
    expect(node.metadata && node.metadata.sisId).toBeUndefined()
    expect(report.warnings.filter(w => w.code === 'GENERATED_ID')).toEqual([])
  })

  it('generates one and keeps the code as sisId when the code is already an id', () => {
    const { locationList, report } = mergeLocationList({
      locationList: wete(), rows: [school({ sourcedId: 'SKMMS265', name: 'Somewhere Else', parentSourcedId: 'SHBOPWE' })]
    })
    // SKMMS265 already exists at School level, so this is a rename, not a creation.
    expect(report.updated).toBe(1)
    // ... whereas a code taken by a node at ANOTHER level cannot become this node's id.
    const collision = mergeLocationList({
      locationList: wete(), rows: [school({ sourcedId: 'SHBOPWE', name: 'Chanjaani Secondary' })]
    })
    const node = flatOf(collision.locationList).find(n => n.label === 'Chanjaani Secondary')
    expect(node.id).not.toBe('SHBOPWE')
    expect(node.metadata.sisId).toBe('SHBOPWE')
    expect(node.sisId).toBeUndefined()
    const warning = collision.report.warnings.find(w => w.code === 'GENERATED_ID')
    expect(warning.message).toContain('already the id of another node')
  })

  it('generates one when the code cannot be a node id at all', () => {
    const { locationList, report } = mergeLocationList({
      locationList: wete(), rows: [school({ sourcedId: 'SK/NEW 1' })]
    })
    const node = flatOf(locationList).find(n => n.label === 'Kojani Primary')
    expect(node.id).not.toBe('SK/NEW 1')
    expect(node.metadata.sisId).toBe('SK/NEW 1')
    expect(node.sisId).toBeUndefined()
    expect(report.warnings.find(w => w.code === 'GENERATED_ID').message).toContain('cannot be used as a node id')
  })

  // A distinct id is a distinct place, so it is created; the resemblance is reported for a human to judge.
  it('creates a look-alike sibling but says so', () => {
    const { locationList, report, changed } = mergeLocationList({
      locationList: wete(),
      rows: [school({ sourcedId: 'SKNEW9', name: 'Bopwe 1 Pre-primary And Primary School' })]
    })
    expect(report.created).toBe(1)
    expect(report.skipped).toBe(0)
    expect(changed).toBe(true)
    expect(report.unsafe).toEqual([])
    const warning = report.warnings.find(w => w.code === 'POSSIBLE_DUPLICATE')
    expect(warning.message).toContain('next to "BOPWE" (id SKMMS265)')
    expect(warning.message).toContain('re-import under the id it already has')
    // Both survive, under the ids their files gave them.
    expect(flatOf(locationList).find(n => n.id === 'SKNEW9')).toBeDefined()
    expect(flatOf(locationList).find(n => n.id === 'SKMMS265').label).toBe('BOPWE')
  })

  it('does NOT flag schools that differ by a single meaningful token', () => {
    const list = wete()
    list.locations.TZ540112.children.SHBOPWE.children.SKA = {
      id: 'SKA', label: 'MKWAJUNI MSINGI A', level: 'School', parent: 'SHBOPWE', children: {}
    }
    const { report } = mergeLocationList({
      locationList: list, rows: [school({ sourcedId: 'SKB', name: 'MKWAJUNI MSINGI B' })]
    })
    expect(report.unsafe).toEqual([])
    expect(report.created).toBe(1)
  })

  it('flags punctuation-only and word-order-only differences', () => {
    const punctuation = mergeLocationList({
      locationList: wete(), rows: [school({ sourcedId: 'SKX', name: 'bopwe.' })]
    })
    expect(punctuation.report.warnings.find(w => w.code === 'POSSIBLE_DUPLICATE').message)
      .toContain('punctuation, spacing or accents')

    const list = wete()
    list.locations.TZ540112.children.SHBOPWE.children.SKY = {
      id: 'SKY', label: 'KOJANI PRIMARY SCHOOL', level: 'School', parent: 'SHBOPWE', children: {}
    }
    const reordered = mergeLocationList({
      locationList: list, rows: [school({ sourcedId: 'SKZ', name: 'PRIMARY SCHOOL KOJANI' })]
    })
    expect(reordered.report.warnings.find(w => w.code === 'POSSIBLE_DUPLICATE').message)
      .toContain('different order')
  })

  it('flags the second of two near-identical rows in one file', () => {
    const { report } = mergeLocationList({
      locationList: wete(),
      rows: [
        school({ sourcedId: 'SK1', name: 'Kojani Primary' }),
        school({ sourcedId: 'SK2', name: 'KOJANI  PRIMARY' })
      ]
    })
    // Distinct ids, so both are created -- but the file's own inconsistency is named.
    expect(report.created).toBe(2)
    const warning = report.warnings.find(w => w.code === 'POSSIBLE_DUPLICATE')
    expect(warning.message).toContain('Kojani Primary')
  })
})
