/**
 * Escape a value for an HTML text node or a quoted attribute (single or double); the one copy, shared by
 * the editor and client search results. Text a lower-trust writer controls must never be parsed as markup.
 */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml (value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => ENTITIES[c])
}

module.exports = { escapeHtml }
