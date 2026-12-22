/**
 * A copy of a document with every string escaped by escapeHtml, for admin templates that are assigned to
 * innerHTML while the values came from a device. Numbers, booleans and null pass through.
 */
const { escapeHtml } = require('./escape-html')

function escapeDocForMarkup (value) {
  if (typeof value === 'string') return escapeHtml(value)
  if (Array.isArray(value)) return value.map(escapeDocForMarkup)
  if (value && typeof value === 'object') {
    const copy = {}
    for (const key of Object.keys(value)) copy[key] = escapeDocForMarkup(value[key])
    return copy
  }
  return value
}

module.exports = { escapeDocForMarkup }
