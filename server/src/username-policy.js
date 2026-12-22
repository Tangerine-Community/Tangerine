/**
 * The character rule for a new username, re-exported unchanged from `shared/identity/username-rule.js`
 * so the wizard and the server agree. Creation only: never run on a sign-in path.
 */
module.exports = require('../../shared/identity/username-rule.js')
