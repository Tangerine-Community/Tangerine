const { insertDocument } = require('./index.js')

// Minimal knex stand-in: enough surface for getColumns, the alterTable loop and the upsert.
function fakeKnex ({ existingColumns = [], alterError = null, failOn = [] }) {
  const added = []
  const inserted = []
  const knex = function (table) {
    return {
      insert (data) {
        return {
          onConflict () {
            return { merge: async () => { inserted.push({ table, data }) } }
          }
        }
      }
    }
  }
  knex.raw = async () => [existingColumns.map(Field => ({ Field }))]
  knex.schema = {
    withSchema: () => ({
      alterTable: async (tableName, fn) => {
        let column
        fn({ text: (name) => { column = name } })
        if (alterError && failOn.includes(column)) throw alterError
        added.push(column)
      }
    })
  }
  knex._added = added
  knex._inserted = inserted
  return knex
}

const tooLong = Object.assign(new Error('Identifier name is too long'), { code: 'ER_TOO_LONG_IDENT' })
const LONG = 'copy_of_numeracy14_end_ba5311d8e9bb44b2849ddebb30d36d12_f57e9e04972a4faab7c150f8b1e7a611'

describe('insertDocument with an over-long column name', () => {
  it('still inserts the document', async () => {
    const knex = fakeKnex({ existingColumns: ['id'], alterError: tooLong, failOn: [LONG] })
    const data = { id: 'doc1', shortone: 'a', [LONG]: 'x', after: 'b' }
    await insertDocument('group-abc', knex, 'form_x', data, 'id')
    expect(knex._inserted).toHaveLength(1)
  })

  it('adds every other column, including ones after the offender', async () => {
    const knex = fakeKnex({ existingColumns: ['id'], alterError: tooLong, failOn: [LONG] })
    const data = { id: 'doc1', shortone: 'a', [LONG]: 'x', after: 'b' }
    await insertDocument('group-abc', knex, 'form_x', data, 'id')
    expect(knex._added).toEqual(['shortone', 'after'])
  })

  it('drops the over-long key from the inserted data so the insert cannot fail on an unknown column', async () => {
    const knex = fakeKnex({ existingColumns: ['id'], alterError: tooLong, failOn: [LONG] })
    const data = { id: 'doc1', shortone: 'a', [LONG]: 'x', after: 'b' }
    await insertDocument('group-abc', knex, 'form_x', data, 'id')
    expect(Object.keys(knex._inserted[0].data)).toEqual(['id', 'shortone', 'after'])
  })

  // The admit case's opposite: an unrelated failure must still be loud.
  it('still throws on an error that is not a too-long identifier', async () => {
    const other = Object.assign(new Error('nope'), { code: 'ER_SOMETHING_ELSE' })
    const knex = fakeKnex({ existingColumns: ['id'], alterError: other, failOn: ['shortone'] })
    await expect(insertDocument('group-abc', knex, 'form_x', { id: 'd', shortone: 'a' }, 'id'))
      .rejects.toThrow()
  })
})
