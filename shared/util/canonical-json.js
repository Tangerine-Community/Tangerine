/**
 * Serialises a JSON value with sorted keys and undefined fields dropped (RFC 8785, JCS).
 * @param {any} value any JSON value
 * @returns {string} the canonical JSON text
 */
function canonicalJson (value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  return `{${Object.keys(value).filter(k => value[k] !== undefined).sort()
    .map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
}

module.exports = { canonicalJson }
