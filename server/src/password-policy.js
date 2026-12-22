/**
 * Server-side password policy, the single gate for every place that sets a password. Two authorities: a device account uses its
 * group's app-config `passwordPolicy` (`validatePasswordForGroup`); a web user uses `T_PASSWORD_POLICY`. The env is not authoritative for a group's own accounts.
 * When neither has an opinion, fall back to the regex every shipped content-set app-config uses.
 */
const fs = require('fs-extra')
const { groupClientPath } = require('./util/safe-names.js')
const { DEFAULT_POLICY, passwordMeetsPolicy, usablePolicy } = require('../../shared/identity/password-rule.js')

function policySource () {
  return process.env.T_PASSWORD_POLICY || DEFAULT_POLICY
}

/**
 * @param {string} password
 * @param {string} [policy] regex source; omitted/null falls back to the env, an empty string means any non-empty password passes
 * @returns {{ok:true}} or {{ok:false, reason:'password_too_short'|'password_policy'}} (too_short is for empty/missing)
 */
function validatePassword (password, policy) {
  if (password === undefined || password === null || String(password).length === 0) {
    return { ok: false, reason: 'password_too_short' }
  }
  // Absent and empty differ: `undefined` lets the env decide, `''` means the policy is deliberately off.
  const source = (policy === undefined || policy === null) ? policySource() : policy
  if (!passwordMeetsPolicy(String(password), source)) {
    return { ok: false, reason: 'password_policy' }
  }
  return { ok: true }
}

/**
 * The policy a group's own devices enforce, read from its app-config. Returns `undefined` for no opinion, `''` when deliberately off.
 * Never throws and never reads an unsafe group id (`groupClientPath` asserts it); not cached, so an editor change takes effect.
 */
async function groupPasswordPolicy (groupId) {
  try {
    const appConfig = JSON.parse(await fs.readFile(groupClientPath(groupId, './app-config.json'), 'utf8'))
    return (typeof appConfig.passwordPolicy === 'string') ? appConfig.passwordPolicy : undefined
  } catch (e) {
    return undefined
  }
}

/**
 * `validatePassword` for a password that belongs to ONE group — every device-account path.
 */
async function validatePasswordForGroup (groupId, password) {
  return validatePassword(password, await groupPasswordPolicy(groupId))
}

const DEFAULT_RECIPE = 'Must contain at least one number and one uppercase and lowercase letter, and at least 8 or more characters'

/**
 * The policy `validatePasswordForGroup` enforces for this group, with the text that explains it.
 * @param {string} groupId
 * @returns {Promise<{passwordPolicy:string, passwordRecipe:string}>} `passwordPolicy` is '' when the group turned it off
 */
async function effectivePasswordPolicyForGroup (groupId) {
  const groupPolicy = await groupPasswordPolicy(groupId)
  if (groupPolicy !== undefined) {
    let recipe = ''
    try {
      const appConfig = JSON.parse(await fs.readFile(groupClientPath(groupId, './app-config.json'), 'utf8'))
      recipe = (typeof appConfig.passwordRecipe === 'string') ? appConfig.passwordRecipe : ''
    } catch (e) {}
    if (usablePolicy(groupPolicy) !== groupPolicy) { return { passwordPolicy: DEFAULT_POLICY, passwordRecipe: DEFAULT_RECIPE } }
    return { passwordPolicy: groupPolicy, passwordRecipe: recipe }
  }
  if (process.env.T_PASSWORD_POLICY) {
    if (usablePolicy(process.env.T_PASSWORD_POLICY) !== process.env.T_PASSWORD_POLICY) { return { passwordPolicy: DEFAULT_POLICY, passwordRecipe: DEFAULT_RECIPE } }
    return { passwordPolicy: process.env.T_PASSWORD_POLICY, passwordRecipe: process.env.T_PASSWORD_RECIPE || '' }
  }
  return { passwordPolicy: DEFAULT_POLICY, passwordRecipe: DEFAULT_RECIPE }
}

module.exports = { validatePassword, validatePasswordForGroup, groupPasswordPolicy, effectivePasswordPolicyForGroup, DEFAULT_POLICY, DEFAULT_RECIPE }
