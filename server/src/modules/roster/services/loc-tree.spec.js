const { flatten, unflatten, calculateDescendantCounts } = require('./loc-tree')

/**
 * These assert the ported functions keep Loc's semantics. The editor and the client read the same
 * files, so a divergence here corrupts lists rather than merely failing a test.
 */

const nested = () => ({
  locationsLevels: ['Region', 'District', 'School'],
  locations: {
    r1: {
      id: 'r1',
      label: 'Nairobi',
      children: {
        d1: {
          id: 'd1',
          label: 'Westlands',
          children: {
            s1: { id: 's1', label: 'Hillcrest', children: {} },
            s2: { id: 's2', label: 'Riverside', children: {} }
          }
        },
        d2: { id: 'd2', label: 'Kasarani', children: {} }
      }
    }
  }
})

describe('loc-tree', () => {
  it('flatten assigns level and parent, and empties children', () => {
    const flat = flatten(nested())
    const byId = flat.locations.reduce((acc, n) => Object.assign(acc, { [n.id]: n }), {})

    expect(flat.locations).toHaveLength(5)
    expect(byId.r1).toMatchObject({ level: 'Region', parent: 'root', children: {} })
    expect(byId.d1).toMatchObject({ level: 'District', parent: 'r1' })
    expect(byId.s2).toMatchObject({ level: 'School', parent: 'd1' })
  })

  it('flatten preserves flat metadata properties', () => {
    const list = nested()
    list.locations.r1.sisId = 'R1'
    list.locations.r1.emisCode = 'C-1'
    const node = flatten(list).locations.find(n => n.id === 'r1')
    expect(node.sisId).toBe('R1')
    expect(node.emisCode).toBe('C-1')
  })

  it('round-trips: a second flatten of an unflattened list is identical', () => {
    // NOTE a nested -> flat -> nested round-trip is not deeply equal to the input, because flatten
    // ADDS `level` and `parent` to every node and unflatten keeps them. Real Loc does the same. The
    // property that matters is that the round-trip is stable from the flat form onwards.
    const once = flatten(nested())
    const twice = flatten(unflatten(once))
    const sort = list => [...list].sort((a, b) => a.id.localeCompare(b.id))
    expect(sort(twice.locations)).toEqual(sort(once.locations))
  })

  it('preserves ids, labels and parentage through a round-trip', () => {
    const before = flatten(nested())
    const after = flatten(unflatten(before))
    const shape = list => [...list]
      .map(n => `${n.level}:${n.id}:${n.label}:${n.parent}`)
      .sort()
    expect(shape(after.locations)).toEqual(shape(before.locations))
  })

  it('unflatten returns only the top level as the root map', () => {
    const rebuilt = unflatten(flatten(nested()))
    expect(Object.keys(rebuilt.locations)).toEqual(['r1'])
    expect(Object.keys(rebuilt.locations.r1.children).sort()).toEqual(['d1', 'd2'])
  })

  it('unflatten deep-clones, so the result shares no objects with its input', () => {
    // The bottom-up children pass makes every node reachable by two routes. Without the deep clone a
    // caller mutating the flat array would silently alter the nested output (and vice versa), which is
    // exactly the kind of aliasing bug that makes a merge non-idempotent.
    const flat = flatten(nested())
    const rebuilt = unflatten(flat)

    flat.locations.find(n => n.id === 'd1').label = 'MUTATED AFTERWARDS'
    expect(rebuilt.locations.r1.children.d1.label).toBe('Westlands')
  })

  it('counts leaves beneath a node, not all descendants', () => {
    // d1 has two schools -> 2. d2 is a leaf -> 0. r1 aggregates d1's 2 and counts leaf d2 as 1 -> 3.
    const counted = calculateDescendantCounts(nested())
    expect(counted.locations.r1.children.d1.descendantsCount).toBe(2)
    expect(counted.locations.r1.children.d2.descendantsCount).toBe(0)
    expect(counted.locations.r1.descendantsCount).toBe(3)
  })

  it('handles an empty list', () => {
    expect(flatten({ locationsLevels: ['Region'], locations: {} }).locations).toEqual([])
    expect(unflatten({ locationsLevels: ['Region'], locations: [] }).locations).toEqual({})
    expect(flatten().locations).toEqual([])
  })
})
