const { parse } = require('acorn')

/**
 * Reduces a view function's text to its parsed form, without positions, spacing, comments or empty statements.
 * @param {string} source - The function's text, or the name of a built-in reduce such as `_count`.
 * @returns {string}
 */
function shapeOf (source) {
  const program = parse(`(${source.trim().replace(/;+$/, '')}\n)`, { ecmaVersion: 'latest' })
  return JSON.stringify(program, (key, value) => {
    if (key === 'start' || key === 'end' || key === 'raw') { return undefined }
    return Array.isArray(value) ? value.filter(node => !node || node.type !== 'EmptyStatement') : value
  })
}

/**
 * Whether two view functions are the same program. Text that does not parse is the same only if identical.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function sameCode (a, b) {
  if (a === b) { return true }
  if (typeof a !== 'string' || typeof b !== 'string') { return false }
  try {
    return shapeOf(a) === shapeOf(b)
  } catch (error) {
    return false
  }
}

/**
 * Whether two `views` objects hold the same views, each with the same map and reduce code.
 * @param {object} [a]
 * @param {object} [b]
 * @returns {boolean}
 */
function sameViews (a, b) {
  const sameKeys = (x, y) => Object.keys(x).sort().join() === Object.keys(y).sort().join()
  if (!a || !b || !sameKeys(a, b)) { return false }
  return Object.keys(a).every(name => sameKeys(a[name], b[name]) &&
    Object.keys(a[name]).every(part => sameCode(a[name][part], b[name][part])))
}

module.exports = { sameCode, sameViews }
