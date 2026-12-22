/**
 * Tests for `shared/roster/placement-fold.js`, the fold the tablet and the server share (here because jest's `rootDir` is `server/src`).
 * Pins the rule itself, independent of `placement.spec.js`, so a change fails here whichever side calls it.
 */

const {
  atMs, beatsInSet, collapseExclusiveSets, destinationInSet, foldEnrolments, winnersInSetByStudent
} = require('../../../../../shared/roster/placement-fold')

// A ladder: two levels of one exclusive set, plus a parallel subject that declares none.
const LEVELS = new Map([
  ['g2-1herufi', { setKey: 'g2::levels', order: 20 }],
  ['g2-2herufi', { setKey: 'g2::levels', order: 30 }],
  ['g2-awali', { setKey: 'g2::levels', order: 10 }],
  // Same set NAME, different grade -- must never be an alternative to the rows above.
  ['g3-2herufi', { setKey: 'g3::levels', order: 30 }]
])
const setOf = id => LEVELS.get(id) || null

// Class ids to groups. `class-maths` deliberately has no group, like a class registered before the
// roster existed.
const GROUPS = new Map([
  ['class-awali', 'g2-awali'],
  ['class-1herufi', 'g2-1herufi'],
  ['class-2herufi', 'g2-2herufi'],
  ['class-g3-2herufi', 'g3-2herufi'],
  ['class-maths', '']
])
const groupOf = id => GROUPS.get(id) || ''

const row = (over = {}) => Object.assign({
  _id: 'r1', studentId: 's1', groupNodeId: 'g2-1herufi',
  fromClassId: 'class-awali', toClassId: 'class-1herufi', at: 1000
}, over)

describe('atMs', () => {
  it('takes a number as it stands', () => {
    expect(atMs(1754000000000)).toBe(1754000000000)
  })

  it('takes the ISO string the form writes into its own input', () => {
    expect(atMs('2026-08-01T00:00:00.000Z')).toBe(Date.parse('2026-08-01T00:00:00.000Z'))
  })

  it('is 0 for nothing readable, so a comparison never yields NaN', () => {
    expect(atMs(undefined)).toBe(0)
    expect(atMs('')).toBe(0)
    expect(atMs('not a date')).toBe(0)
  })
})

describe('beatsInSet', () => {
  it('prefers the higher order even when the lower one is newer', () => {
    const higher = row({ _id: 'a', groupNodeId: 'g2-2herufi', at: 1 })
    const lower = row({ _id: 'b', groupNodeId: 'g2-1herufi', at: 999999 })
    expect(beatsInSet(higher, setOf('g2-2herufi'), lower, setOf('g2-1herufi'))).toBe(true)
    expect(beatsInSet(lower, setOf('g2-1herufi'), higher, setOf('g2-2herufi'))).toBe(false)
  })

  it('falls to the date only when the orders are equal', () => {
    const older = row({ _id: 'a', at: 1 })
    const newer = row({ _id: 'b', at: 2 })
    const declared = setOf('g2-1herufi')
    expect(beatsInSet(newer, declared, older, declared)).toBe(true)
    expect(beatsInSet(older, declared, newer, declared)).toBe(false)
  })

  it('falls to the id when order and date are both equal, so the answer is deterministic', () => {
    const declared = setOf('g2-1herufi')
    expect(beatsInSet(row({ _id: 'b' }), declared, row({ _id: 'a' }), declared)).toBe(true)
    expect(beatsInSet(row({ _id: 'a' }), declared, row({ _id: 'b' }), declared)).toBe(false)
  })

  it('never lets an undeclared order beat a declared one', () => {
    const declared = { setKey: 'g2::levels', order: 20 }
    const undeclared = { setKey: 'g2::levels', order: null }
    expect(beatsInSet(row(), undeclared, row({ _id: 'a' }), declared)).toBe(false)
    expect(beatsInSet(row(), declared, row({ _id: 'zzz' }), undeclared)).toBe(true)
  })
})

describe('collapseExclusiveSets', () => {
  it('keeps the highest level when two teachers moved one child blind', () => {
    const moved = [
      row({ _id: 'a', groupNodeId: 'g2-1herufi', toClassId: 'class-1herufi', at: 2000 }),
      row({ _id: 'b', groupNodeId: 'g2-2herufi', toClassId: 'class-2herufi', at: 1000 })
    ]
    const out = collapseExclusiveSets(moved, setOf)
    expect(out.moved.map(r => r._id)).toEqual(['b'])
    expect([...out.placedSetKeys]).toEqual(['g2::levels'])
  })

  it('keeps a parallel subject alongside the level — that child really is in both', () => {
    const moved = [
      row({ _id: 'a', groupNodeId: 'g2-2herufi', toClassId: 'class-2herufi' }),
      row({ _id: 'm', groupNodeId: 'g2-maths', toClassId: 'class-maths' })
    ]
    const out = collapseExclusiveSets(moved, setOf)
    expect(out.moved.map(r => r._id).sort()).toEqual(['a', 'm'])
  })

  it('scopes the set to its grade', () => {
    const moved = [
      row({ _id: 'a', groupNodeId: 'g2-2herufi', toClassId: 'class-2herufi' }),
      row({ _id: 'b', groupNodeId: 'g3-2herufi', toClassId: 'class-g3-2herufi' })
    ]
    const out = collapseExclusiveSets(moved, setOf)
    expect(out.moved.map(r => r._id).sort()).toEqual(['a', 'b'])
    expect([...out.placedSetKeys].sort()).toEqual(['g2::levels', 'g3::levels'])
  })

  it('hands back the SAME array when nothing declares a set', () => {
    const moved = [row({ groupNodeId: 'g2-maths' })]
    const out = collapseExclusiveSets(moved, setOf)
    expect(out.moved).toBe(moved)
    expect(out.placedSetKeys.size).toBe(0)
  })
})

describe('foldEnrolments', () => {
  it('returns the stored enrolment untouched when there are no rows', () => {
    const base = ['class-awali', 'class-maths']
    expect(foldEnrolments({ base, moved: [], groupOf, setOf })).toEqual(base)
  })

  it('replaces the origin group rather than adding to it', () => {
    const out = foldEnrolments({
      base: ['class-awali'],
      moved: [row()],
      groupOf,
      setOf
    })
    expect(out).toEqual(['class-1herufi'])
  })

  it('vacates the origin by GROUP, not by class id — the same class is registered twice', () => {
    // Her core names one variant; the teacher moved her from another variant of the same group.
    const groups = new Map(GROUPS).set('class-awali-b', 'g2-awali')
    const out = foldEnrolments({
      base: ['class-awali-b'],
      moved: [row({ fromClassId: 'class-awali' })],
      groupOf: id => groups.get(id) || '',
      setOf
    })
    expect(out).toEqual(['class-1herufi'])
  })

  it('vacates the OTHER level of the set even though no row names it', () => {
    // The live bug: she is stored in 1 Herufi, a second teacher moved her from Awali into 2 Herufi,
    // and that row never mentions 1 Herufi.
    const out = foldEnrolments({
      base: ['class-1herufi'],
      moved: [row({ _id: 'b', groupNodeId: 'g2-2herufi', fromClassId: 'class-awali', toClassId: 'class-2herufi' })],
      groupOf,
      setOf
    })
    expect(out).toEqual(['class-2herufi'])
  })

  it('leaves a parallel subject alone when she is moved within the levels', () => {
    const out = foldEnrolments({
      base: ['class-awali', 'class-maths'],
      moved: [row()],
      groupOf,
      setOf
    })
    expect(out.sort()).toEqual(['class-1herufi', 'class-maths'])
  })

  it('never supersedes a class whose group is unknown', () => {
    const out = foldEnrolments({
      base: ['class-maths'],
      moved: [row()],
      groupOf,
      setOf
    })
    expect(out.sort()).toEqual(['class-1herufi', 'class-maths'])
  })

  it('treats a blank destination as leaving, so subtraction reaches the roster', () => {
    const out = foldEnrolments({
      base: ['class-awali'],
      moved: [row({ toClassId: '' })],
      groupOf,
      setOf
    })
    expect(out).toEqual([])
  })

  it('discards a destination a later row has already left', () => {
    const out = foldEnrolments({
      base: ['class-awali'],
      moved: [
        row({ _id: 'a', groupNodeId: 'g2-1herufi', toClassId: 'class-1herufi', at: 1000 }),
        row({ _id: 'b', groupNodeId: 'g2-maths', fromClassId: 'class-1herufi', toClassId: 'class-maths', at: 2000 })
      ],
      groupOf,
      setOf
    })
    expect(out).toEqual(['class-maths'])
  })

  it('declaring no sets at all is the pre-set answer', () => {
    // Two rows in two groups both survive, which is right for parallel subjects and was the whole
    // behaviour before exclusive sets existed.
    const out = foldEnrolments({
      base: ['class-awali'],
      moved: [
        row({ _id: 'a', groupNodeId: 'g2-1herufi', toClassId: 'class-1herufi', at: 2000 }),
        row({ _id: 'b', groupNodeId: 'g2-2herufi', toClassId: 'class-2herufi', at: 1000 })
      ],
      groupOf,
      setOf: null
    })
    expect(out.sort()).toEqual(['class-1herufi', 'class-2herufi'])
  })
})

describe('winnersInSetByStudent', () => {
  // This is the entry point the class roster uses, and the one whose absence left the bug on screen
  // after the other two folds were fixed.
  const rows = [
    row({ _id: 'a', studentId: 's1', groupNodeId: 'g2-1herufi', toClassId: 'class-1herufi', at: 2000 }),
    row({ _id: 'b', studentId: 's1', groupNodeId: 'g2-2herufi', toClassId: 'class-2herufi', at: 1000 }),
    row({ _id: 'c', studentId: 's2', groupNodeId: 'g2-1herufi', toClassId: 'class-1herufi', at: 1000 }),
    row({ _id: 'm', studentId: 's3', groupNodeId: 'g2-maths', toClassId: 'class-maths', at: 9000 })
  ]

  it('gives each child her one winner within the set, ignoring rows outside it', () => {
    const winners = winnersInSetByStudent(rows, setOf, 'g2::levels')
    expect([...winners.keys()].sort()).toEqual(['s1', 's2'])
    expect(winners.get('s1')._id).toBe('b')          // higher order beats the newer row
    expect(winners.get('s2')._id).toBe('c')
  })

  it('agrees with foldEnrolments about which class holds the child', () => {
    // The invariant the extraction exists to guarantee: the "where is she" answer and the
    // "is she in this class" answer cannot disagree, because both now come from one rule.
    const winners = winnersInSetByStudent(rows, setOf, 'g2::levels')
    const folded = foldEnrolments({
      base: ['class-awali'],
      moved: rows.filter(r => r.studentId === 's1'),
      groupOf,
      setOf
    })
    expect(folded).toContain(winners.get('s1').toClassId)
    expect(folded).not.toContain('class-1herufi')
  })

  it('is empty without a set key, so a class outside any set falls through untouched', () => {
    expect(winnersInSetByStudent(rows, setOf, '').size).toBe(0)
  })
})

/**
 * `destinationInSet`: what an assessment says about where it sent the child.
 * A child taught per subject holds several classes, so one subject's row must not count as another's move.
 */
describe('destinationInSet', () => {
  // A parallel subject that declares no set — a real second ladder, unlike `class-maths` above which
  // carries no group at all.
  const LANG = new Map([...LEVELS.entries(), ['g2-language', null]])
  const langSetOf = id => LANG.get(id) || null
  const LANG_GROUPS = new Map([...GROUPS.entries(), ['class-language', 'g2-language']])
  const langGroupOf = id => LANG_GROUPS.get(id) || ''

  const dest = (assessedGroup, current, opts = {}) => destinationInSet({
    assessedGroup,
    current,
    groupOf: opts.groupOf || langGroupOf,
    setOf: opts.setOf === undefined ? langSetOf : opts.setOf
  })

  it('returns the assessed group\'s own class when the child is still in it', () => {
    expect(dest('g2-awali', ['class-awali'])).toBe('class-awali')
  })

  it('follows the child up the ladder when the result moved her', () => {
    expect(dest('g2-awali', ['class-1herufi'])).toBe('class-1herufi')
  })

  it('prefers the assessed group over anything else in the set, whatever the order', () => {
    // She should never hold two of one set, but if a stale list says she does, "did not move" is the
    // claim this result can support -- not a move to the other one.
    expect(dest('g2-awali', ['class-2herufi', 'class-awali'])).toBe('class-awali')
  })

  it('NEVER answers with a parallel subject the child also holds', () => {
    // THE FABRICATED MOVE. Assessed in the levels ladder, no longer in it, but enrolled in Language:
    // the old code called Language the destination. Nothing in this set is held, so nothing is claimed.
    expect(dest('g2-awali', ['class-language'])).toBe('')
  })

  it('ignores a parallel subject while still finding the real destination', () => {
    expect(dest('g2-awali', ['class-language', 'class-2herufi'])).toBe('class-2herufi')
  })

  it('claims nothing when the assessed group declares no set and she has left it', () => {
    // A result in a group outside every set can only ever say "she is still here" or say nothing.
    expect(dest('g2-language', ['class-2herufi'])).toBe('')
  })

  it('does not cross grades, even for the same set name', () => {
    expect(dest('g2-awali', ['class-g3-2herufi'])).toBe('')
  })

  it('skips a class whose group is unknown rather than calling it the destination', () => {
    expect(dest('g2-awali', ['class-maths'])).toBe('')
  })

  it('falls back to matching the group alone when no set lookup is supplied', () => {
    expect(dest('g2-awali', ['class-awali'], { setOf: null })).toBe('class-awali')
    expect(dest('g2-awali', ['class-2herufi'], { setOf: null })).toBe('')
  })

  it('claims nothing when the child holds nothing, or the assessed group is unknown', () => {
    expect(dest('g2-awali', [])).toBe('')
    expect(dest('', ['class-2herufi'])).toBe('')
  })
})
