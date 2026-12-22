/**
 * Grid items marked incorrect with a row marker must score as incorrect in the CSV and MySQL
 * exports, for records saved before and after the tangy-form row-marker fix.
 */

process.env.T_MODULES = "[]"

jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const csv = require('./index.js')
const mysql = require('../mysql-js/index.js')

const item = (n, value, pressed, highlighted = false) => ({ name: `i${n}`, value, pressed, highlighted })

// Row 1 marked, item 6 tapped, item 7 last attempted, as saved by the fixed grid.
const markedRowNow = [
  item(1, 'on', true), item(2, 'on', true), item(3, 'on', true), item(4, 'on', true),
  item(5, '', false), item(6, 'on', true), item(7, '', false, true), item(8, '', false)
]
// Same marks as saved by the untimed grid before the fix: a row marker set pressed only.
const markedRowBefore = markedRowNow.map(state => state.name === 'i6' ? state : Object.assign({}, state, { value: '' }))
// Timed grid before the fix: a row marked then cleared left value 'off' with pressed false.
const clearedRowBefore = markedRowNow.map(state => ['i1', 'i2', 'i3', 'i4'].includes(state.name)
  ? Object.assign({}, state, { value: 'off', pressed: false })
  : state)

const docWith = (tagName, value) => ({
  _id: 'r1',
  type: 'response',
  form: { id: 'f1' },
  items: [{ id: 'sec1', inputs: [{ tagName, name: 'g', duration: 60, timeRemaining: 30, value }] }]
})

/**
 * Reads per-item digits and the correct/attempted counts from both exports.
 * @param {string} tagName TANGY-TIMED or TANGY-UNTIMED-GRID
 * @param {Array} value saved grid value
 * @returns {Promise<object>} csv and mysql readouts
 */
async function exportsOf(tagName, value) {
  const doc = docWith(tagName, value)
  const flatCsv = await csv.generateFlatResponse(doc, false, 'group-x')
  const flatMysql = await mysql.generateFlatResponse(doc, false, 'group-x')
  return {
    csv: {
      items: value.map(state => flatCsv[`f1.sec1.g_${state.name}`]).join(''),
      correct: flatCsv['f1.sec1.g.number_of_items_correct'],
      attempted: flatCsv['f1.sec1.g.number_of_items_attempted']
    },
    mysql: {
      items: flatMysql['g_items'].split(',').join(''),
      correct: flatMysql['g.correct'],
      attempted: flatMysql['g.attempted']
    }
  }
}

describe.each(['TANGY-TIMED', 'TANGY-UNTIMED-GRID'])('%s row-marked scoring', (tagName) => {
  const expectBoth = (result, expected) => {
    expect(result.csv).toEqual(expected)
    expect(result.mysql).toEqual(expected)
  }

  it('scores a row marked by the fixed grid', async () => {
    expectBoth(await exportsOf(tagName, markedRowNow), { items: '0000101.', correct: 2, attempted: 7 })
  })

  it('scores a row marked before the fix, when only pressed was set', async () => {
    expectBoth(await exportsOf(tagName, markedRowBefore), { items: '0000101.', correct: 2, attempted: 7 })
  })

  it('scores a row marked then cleared before the fix as correct', async () => {
    expectBoth(await exportsOf(tagName, clearedRowBefore), { items: '1111101.', correct: 6, attempted: 7 })
  })
})

describe('TANGY-UNTIMED-GRID with no last attempted item', () => {
  it('counts every unmarked item as correct', async () => {
    const value = [item(1, '', false), item(2, 'on', true), item(3, '', false)]
    const result = await exportsOf('TANGY-UNTIMED-GRID', value)
    expect(result.csv).toMatchObject({ items: '101', correct: 2 })
    expect(result.mysql).toMatchObject({ items: '101', correct: 2 })
  })
})
