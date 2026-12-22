/**
 * CSV formula injection guard: a cell starting with = + - @ (or a leading tab or carriage return) gets a leading apostrophe.
 * A plain number, negative included, is data and is left alone. The one copy: server CSV writers and the editor.
 */
const FORMULA_START = /^[=+\-@\t\r]/
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/

function csvSafe (value) {
  // Checks an array or object cell value by value.
  if (Array.isArray(value)) { return value.map(csvSafe) }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, csvSafe(v)]))
  }
  if (typeof value !== 'string' || !FORMULA_START.test(value) || PLAIN_NUMBER.test(value)) { return value }
  return `'${value}`
}

module.exports = { csvSafe }
