/**
 * Helpers every module editor screen shares: browser code kept in util/ so server specs can require it.
 * Served at /editor-modules/shared/ui-helpers.js, loaded before a module's app.js as globalThis.TangerineModuleUi.
 * Plain ES2017, no imports: it runs unbundled in the editor shell.
 */
(function (root) {
  // Every character that can open a tag or close an attribute. Missing values show as nothing.
  const escape = (value) => (value === undefined || value === null ? '' : String(value))
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

  // The group id is in the PATH on both routes that reach a module screen: the editor shell route
  // (/#/groups/<groupId>/modules/<id>, in the hash) and the server UI route (/editor-modules/<groupId>/<id>/).
  const groupIdFromUrl = (href) => (String(href || '').match(/\/(?:editor-modules|groups)\/(group-[^/#?]+)\//) || [])[1]

  const api = Object.freeze({ escape, groupIdFromUrl })
  if (typeof module === 'object' && module && module.exports) module.exports = api
  else root.TangerineModuleUi = api
})(typeof globalThis !== 'undefined' ? globalThis : this)
