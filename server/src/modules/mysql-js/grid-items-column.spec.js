/**
 * InnoDB caps a table at 1017 columns, so per-item grid values must collapse into a single
 * `<name>_items` column, keeping the derived scoring intact.
 */
const { generateFlatResponse } = require('./index.js')

// item3 is highlighted, which marks the last item attempted, so item4 scores '.' (not attempted).
const gridInput = (tagName) => ({
  tagName,
  name: 'letters',
  duration: 60,
  timeRemaining: 30,
  value: [
    { name: 'item1', value: '' },
    { name: 'item2', value: 'on' },
    { name: 'item3', value: '', highlighted: true },
    { name: 'item4', value: '' }
  ]
})

const docWith = (input) => ({
  _id: 'response-1',
  form: { id: 'early-grade-reading', title: 'EGRA' },
  items: [{ id: 'item-set-1', inputs: [input] }]
})

describe('mysql-js grid outputs', () => {

  it('collapses TANGY-TIMED item values into one comma separated column', async () => {
    const flat = await generateFlatResponse(docWith(gridInput('TANGY-TIMED')), false)
    expect(flat['letters_items']).toBe('1,0,1,.')
  })

  it('collapses TANGY-UNTIMED-GRID item values into one comma separated column', async () => {
    const flat = await generateFlatResponse(docWith(gridInput('TANGY-UNTIMED-GRID')), false)
    expect(flat['letters_items']).toBe('1,0,1,.')
  })

  it('emits no per-item column for either grid', async () => {
    for (const tagName of ['TANGY-TIMED', 'TANGY-UNTIMED-GRID']) {
      const flat = await generateFlatResponse(docWith(gridInput(tagName)), false)
      const perItem = Object.keys(flat).filter(key => /^letters_item\d+$/.test(key))
      expect(perItem).toEqual([])
    }
  })

  it('keeps the derived summary columns', async () => {
    const flat = await generateFlatResponse(docWith(gridInput('TANGY-TIMED')), false)
    expect(flat['letters.attempted']).toBe(3)
    expect(flat['letters.correct']).toBe(2)
    expect(flat['letters.duration']).toBe(60)
  })

})
