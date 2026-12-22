const { startingGroupCounts, NONE } = require('./starting-groups')

function core (school, grade, section, startingGroup) {
  const doc = {
    rosterStudentCore: true,
    // School comes off the resolved location map, exactly as the class import reads it — never an input.
    location: { School: school },
    items: [{ inputs: [
      { name: 'grade', value: grade },
      { name: 'section', value: section }
    ] }]
  }
  if (startingGroup !== undefined) doc.rosterStartingGroup = startingGroup
  return doc
}

function dbOf (docs) {
  return { find: async () => ({ docs }) }
}

describe('startingGroupCounts', () => {
  it('counts one row per school, grade, stream and starting group', async () => {
    const counts = await startingGroupCounts(dbOf([
      core('12210517', '2', 'A', 'grade2-awali-silabi'),
      core('12210517', '2', 'A', 'grade2-awali-silabi'),
      core('12210517', '2', 'A', 'grade2-awali-maneno')
    ]))
    expect(counts).toEqual([
      { school: '12210517', grade: '2', gradeDigits: '2', stream: 'A', startingGroup: 'grade2-awali-maneno', count: 1 },
      { school: '12210517', grade: '2', gradeDigits: '2', stream: 'A', startingGroup: 'grade2-awali-silabi', count: 2 }
    ])
  })

  /**
   * The children the split CANNOT place are the reason the screen shows this at all, so they must be
   * counted rather than filtered out — a screen that showed only the placeable ones would read as "all
   * accounted for" on exactly the file that is about to be refused.
   */
  it('counts a child with no starting group instead of dropping her', async () => {
    const counts = await startingGroupCounts(dbOf([
      core('12210517', '2', 'A', 'grade2-awali-silabi'),
      core('12210517', '2', 'A'),
      core('12210517', '2', 'A', '')
    ]))
    const none = counts.find(entry => entry.startingGroup === NONE)
    expect(none.count).toBe(2)
  })

  /** The curriculum list says `grade2`; a child's record says `"2"`. Every consumer needs the join. */
  it('reduces a grade to its digits so a class node and a student record can be joined', async () => {
    const counts = await startingGroupCounts(dbOf([
      core('12210517', 'Grade 2', 'A', 'grade2-awali-silabi')
    ]))
    expect(counts[0].gradeDigits).toBe('2')
    expect(counts[0].grade).toBe('Grade 2')
  })

  it('keeps schools and streams apart', async () => {
    const counts = await startingGroupCounts(dbOf([
      core('12210517', '2', 'A', 'grade2-awali-silabi'),
      core('12210518', '2', 'A', 'grade2-awali-silabi'),
      core('12210517', '2', 'B', 'grade2-awali-silabi')
    ]))
    expect(counts).toHaveLength(3)
    expect(counts.every(entry => entry.count === 1)).toBe(true)
  })
})
