/**
 * The password rule for device accounts, one copy shared by the server, the tablet and the editor.
 * A rule is stored as a regex source (`passwordPolicy`); the editor builds it from four settings.
 * An empty rule is off; a rule that does not compile is checked as `DEFAULT_POLICY`.
 */

const DEFAULT_POLICY = '(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}'

const DEFAULT_SETTINGS = { minLength: 8, upperAndLower: true, number: true, special: false }

const MIN_LENGTH_FLOOR = 8

const NUMBER = '(?=.*\\d)'
const UPPER_AND_LOWER = '(?=.*[a-z])(?=.*[A-Z])'
const SPECIAL = '(?=.*[^A-Za-z0-9])'
const SETTINGS_SHAPE = /^(\(\?=\.\*\\d\))?(\(\?=\.\*\[a-z\]\)\(\?=\.\*\[A-Z\]\))?(\(\?=\.\*\[\^A-Za-z0-9\]\))?\.\{(\d+),\}$/

/**
 * @param {string} policy regex source
 * @returns {boolean} true when `new RegExp(policy)` succeeds
 */
function policyCompiles (policy) {
  try { new RegExp(policy); return true } catch (e) { return false }
}

/**
 * The rule to check against: '' stays off, a compiling regex is used as written, anything else is the default.
 * @param {string} policy
 * @returns {string}
 */
function usablePolicy (policy) {
  if (policy === '') { return '' }
  return (typeof policy === 'string' && policyCompiles(policy)) ? policy : DEFAULT_POLICY
}

/**
 * @param {string} password
 * @param {string} policy regex source; '' or missing means no rule
 * @returns {boolean}
 */
function passwordMeetsPolicy (password, policy) {
  if (!policy) { return true }
  const source = usablePolicy(policy)
  return !source || new RegExp(source).test(String(password || ''))
}

/**
 * @param {{minLength:number, upperAndLower:boolean, number:boolean, special:boolean}} settings
 * @returns {string} regex source; the default settings give exactly `DEFAULT_POLICY`
 */
function policyFromSettings (settings) {
  return (settings.number ? NUMBER : '') +
    (settings.upperAndLower ? UPPER_AND_LOWER : '') +
    (settings.special ? SPECIAL : '') +
    `.{${Math.floor(Number(settings.minLength))},}`
}

/**
 * The settings a regex was built from, or null when it was written by hand.
 * @param {string} policy
 * @returns {{minLength:number, upperAndLower:boolean, number:boolean, special:boolean}|null}
 */
function settingsFromPolicy (policy) {
  const m = SETTINGS_SHAPE.exec(typeof policy === 'string' ? policy : '')
  if (!m) { return null }
  return { minLength: Number(m[4]), upperAndLower: !!m[2], number: !!m[1], special: !!m[3] }
}

/**
 * The settings in one English sentence, the text a tablet shows next to the password field.
 * @param {{minLength:number, upperAndLower:boolean, number:boolean, special:boolean}} settings
 * @returns {string}
 */
function recipeFromSettings (settings) {
  const parts = []
  if (settings.upperAndLower) { parts.push('an uppercase letter', 'a lowercase letter') }
  if (settings.number) { parts.push('a number') }
  if (settings.special) { parts.push('a special character such as ! or #') }
  const length = `At least ${Math.floor(Number(settings.minLength))} characters`
  if (!parts.length) { return `${length}.` }
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
  return `${length}, with ${list}.`
}

module.exports = {
  DEFAULT_POLICY, DEFAULT_SETTINGS, MIN_LENGTH_FLOOR,
  policyCompiles, usablePolicy, passwordMeetsPolicy,
  policyFromSettings, settingsFromPolicy, recipeFromSettings
}
