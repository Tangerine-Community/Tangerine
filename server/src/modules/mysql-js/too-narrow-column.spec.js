const { insertDocument } = require('./index.js')

// Minimal knex stand-in. The first N inserts fail the way MySQL fails on an over-long value, and
// every widening alter the code runs in response is recorded. Adding a missing column calls
// t.text(col) with no .alter(), so only widenings land in _altered.
function fakeKnex (existingColumns, failures, sqlMessage) {
  let remaining = failures
  const inserted = []
  const altered = []
  const knex = function () {
    return {
      insert: (data) => ({
        onConflict: () => ({
          merge: async () => {
            if (remaining > 0) {
              remaining--
              const e = new Error(sqlMessage)
              e.code = 'ER_DATA_TOO_LONG'
              e.sqlMessage = sqlMessage
              throw e
            }
            inserted.push(data)
          }
        })
      })
    }
  }
  knex.raw = async () => [existingColumns.map(Field => ({ Field }))]
  knex.schema = {
    withSchema: () => ({
      alterTable: async (table, fn) => fn({ text: (col) => ({ alter: () => altered.push(col) }) })
    })
  }
  knex._inserted = inserted
  knex._altered = altered
  return knex
}

const TOO_LONG = "Data too long for column 'sr_classId' at row 1"
// A real teach classId: school + year + period + grade + class + suffix, 46 chars against a
// column created as varchar(36).
const CLASS_ID = 'SKMS2012026AsubuhiG2Asubuhi16Graduate1448487214'

describe('a column created too narrow for the value', () => {
  it('widens the named column and lands the row instead of losing it', async () => {
    const knex = fakeKnex(['ID', 'sr_classId'], 1, TOO_LONG)
    const data = { ID: 'attendance-1-student-1', sr_classId: CLASS_ID }
    await insertDocument('group-abc', knex, 'attendance', data, 'ID')
    expect(knex._altered).toEqual(['sr_classId'])
    expect(knex._inserted[0]).toEqual(data)
  })

  it('retries once only, and still throws when the retry also fails', async () => {
    const knex = fakeKnex(['ID', 'sr_classId'], 2, TOO_LONG)
    await expect(
      insertDocument('group-abc', knex, 'attendance', { ID: 'a', sr_classId: CLASS_ID }, 'ID')
    ).rejects.toBeTruthy()
    expect(knex._altered).toEqual(['sr_classId'])
    expect(knex._inserted).toEqual([])
  })

  // The admit case: a row that fits must insert with no schema change at all.
  it('alters nothing when the insert succeeds', async () => {
    const knex = fakeKnex(['ID', 'sr_classId'], 0, TOO_LONG)
    const data = { ID: 'a', sr_classId: 'short' }
    await insertDocument('group-abc', knex, 'attendance', data, 'ID')
    expect(knex._altered).toEqual([])
    expect(knex._inserted[0]).toEqual(data)
  })
})
