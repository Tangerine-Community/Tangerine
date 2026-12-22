const assert = require('node:assert/strict')
const { EDITOR_ELEMENTS, GRID_ELEMENTS, GRID_FIELDS, LANG_MODES } = require('../options.js')

test('options: the editor elements include consent and the grids, with no duplicates', () => {
  assert.ok(EDITOR_ELEMENTS.includes('tangy-consent'))
  assert.ok(EDITOR_ELEMENTS.every((e) => /^tangy-[a-z-]+$/.test(e)))
  assert.equal(new Set(EDITOR_ELEMENTS).size, EDITOR_ELEMENTS.length)
  for (const g of GRID_ELEMENTS) assert.ok(EDITOR_ELEMENTS.includes(g), g)
})

test('options: the language modes are the three the writer understands', () => {
  assert.deepEqual(LANG_MODES.map((m) => m.id), ['tlang', 'single', 'all'])
})

test('options: the grid fields are the four the review panel sets', () => {
  assert.deepEqual(GRID_FIELDS, ['columns', 'duration', 'autoStop', 'autoStopMode'])
})
