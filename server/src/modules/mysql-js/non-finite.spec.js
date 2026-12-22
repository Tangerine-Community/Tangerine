const { generateFlatResponse, insertDocument } = require('./index.js')

const timedGrid = (duration, timeRemaining) => ({
  tagName: 'TANGY-TIMED',
  name: 'literacy06_tt_grid',
  duration,
  timeRemaining,
  value: [
    { name: 'item1', value: '' },
    { name: 'item2', value: '' },
    { name: 'item3', value: '', highlighted: true }
  ]
})

const flatten = async (input) => await generateFlatResponse({
  _id: 'r1', form: { id: 'f1' }, items: [{ inputs: [input] }]
}, false)

describe('items_per_minute with no elapsed time', () => {
  // The emitted value passes through setVariable, so an empty rate renders as whatever
  // T_REPORTING_MARK_OPTIONAL_NO_ANSWER_WITH is configured to -- the same treatment its siblings
  // item_at_time and time_interm_captured already get. What must never happen is a non-finite number.
  it('does not emit Infinity when duration equals time_remaining', async () => {
    const flat = await flatten(timedGrid(60, 60))
    const rate = flat['literacy06_tt_grid.items_per_minute']
    expect(rate === Infinity || rate === -Infinity || Number.isNaN(rate)).toBe(false)
    expect(rate).toBe(flat['literacy06_tt_grid.item_at_time'])
  })

  it('does not emit NaN when duration and time_remaining are both absent', async () => {
    const flat = await flatten(timedGrid(undefined, undefined))
    const rate = flat['literacy06_tt_grid.items_per_minute']
    expect(rate === Infinity || rate === -Infinity || Number.isNaN(rate)).toBe(false)
    expect(rate).toBe(flat['literacy06_tt_grid.item_at_time'])
  })

  // The admit case: a real rate must still be computed.
  it('still computes the rate when time actually elapsed', async () => {
    const flat = await flatten(timedGrid(60, 30))
    expect(flat['literacy06_tt_grid.items_per_minute']).toBe(6)
  })
})

// Minimal knex stand-in that records what would reach the SQL.
function fakeKnex (existingColumns) {
  const inserted = []
  const knex = function () {
    return { insert: (data) => ({ onConflict: () => ({ merge: async () => { inserted.push(data) } }) }) }
  }
  knex.raw = async () => [existingColumns.map(Field => ({ Field }))]
  knex.schema = { withSchema: () => ({ alterTable: async () => {} }) }
  knex._inserted = inserted
  return knex
}

describe('non-finite numbers at the MySQL boundary', () => {
  it('never lets Infinity or NaN reach the insert', async () => {
    const knex = fakeKnex(['id', 'rate', 'bad', 'good'])
    const data = { id: 'd1', rate: Infinity, bad: NaN, good: 42 }
    await insertDocument('group-abc', knex, 'form_x', data, 'id')
    expect(knex._inserted[0]).toEqual({ id: 'd1', rate: '', bad: '', good: 42 })
  })

  it('also catches negative Infinity', async () => {
    const knex = fakeKnex(['id', 'rate'])
    await insertDocument('group-abc', knex, 'form_x', { id: 'd1', rate: -Infinity }, 'id')
    expect(knex._inserted[0].rate).toBe('')
  })
})
