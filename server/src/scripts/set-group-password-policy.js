#!/usr/bin/env node

// Save the site password rule in every group whose app-config.json has none.
//   set-group-password-policy.js [groupId] [--write]   (no groupId sweeps every group; dry run unless --write)
// Groups with their own rule, an empty rule or no-password sign-in are listed and never changed. Safe to re-run.

const fs = require('fs')
const path = require('path')
const { effectivePasswordPolicyForGroup } = require('../password-policy.js')

const GROUPS_DIR = '/tangerine/groups'

/**
 * @param {object} appConfig a group's app-config.json
 * @returns {'no_password'|'missing'|'empty'|'own'}
 */
function classify (appConfig) {
  if (appConfig.noPassword) return 'no_password'
  if (typeof appConfig.passwordPolicy !== 'string') return 'missing'
  return appConfig.passwordPolicy === '' ? 'empty' : 'own'
}

/**
 * Sort the groups by password setting and, with `write`, save the site rule in the ones that have none.
 * @param {{groupsDir?: string, groupIds?: string[], write?: boolean, policyFor?: Function, log?: Function}} options
 * @returns {Promise<{no_password: string[], missing: string[], empty: string[], own: string[], failed: string[], written: number}>}
 */
async function setPasswordPolicies ({ groupsDir = GROUPS_DIR, groupIds, write = false, policyFor = effectivePasswordPolicyForGroup, log = console.log } = {}) {
  const ids = groupIds || fs.readdirSync(groupsDir).filter(id => fs.existsSync(path.join(groupsDir, id, 'client', 'app-config.json')))
  const report = { no_password: [], missing: [], empty: [], own: [], failed: [], written: 0 }
  for (const id of ids) {
    const file = path.join(groupsDir, id, 'client', 'app-config.json')
    try {
      const appConfig = JSON.parse(fs.readFileSync(file, 'utf8'))
      const kind = classify(appConfig)
      report[kind].push(id)
      if (kind !== 'missing') continue
      if (write) {
        const { passwordPolicy, passwordRecipe } = await policyFor(id)
        const temporary = path.join(groupsDir, id, '.app-config.json.tmp')
        fs.writeFileSync(temporary, JSON.stringify({ ...appConfig, passwordPolicy, passwordRecipe }, null, 2))
        fs.renameSync(temporary, file)
        report.written++
      }
      log(`${write ? 'written' : 'dry    '} ${id} | site password rule`)
    } catch (error) {
      report.failed.push(id)
      log(`FAIL    ${id}: ${error.message || error}`)
    }
  }
  return report
}

async function go (args = process.argv.slice(2)) {
  if (args.includes('--help')) {
    console.log('Usage: set-group-password-policy.js [groupId] [--write]')
    return
  }
  const write = args.includes('--write')
  const groupArg = args.find(arg => !arg.startsWith('--'))
  const report = await setPasswordPolicies({ write, groupIds: groupArg ? [groupArg] : undefined })
  for (const id of report.no_password) console.log(`no-password sign-in, not changed: ${id}`)
  console.log(`${report.missing.length} group(s) with no rule, ${report.written} written. Not changed: ${report.own.length} with their own rule, ` +
    `${report.empty.length} with an empty rule (any password), ${report.no_password.length} without passwords. ${report.failed.length} failed.`)
  if (!write) console.log('DRY RUN -- nothing written. Re-run with --write to apply.')
  if (report.failed.length) process.exitCode = 1
}

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { classify, setPasswordPolicies }
