#!/usr/bin/env node
// v3.50.4: give the Admin role of every existing group the dashboard permission. Idempotent.
const { grantOnGroups } = require('./v3.50.3.js')
const { grantToRoles } = require('../modules/module-permissions.js')

const PERMISSION = 'can_access_dashboard'

/**
 * Adds the dashboard permission to each group's Admin role that lacks it.
 * @returns {Promise<{granted: number, failed: number}>}
 */
const grantDashboardOnGroups = (groupsDb) =>
  grantOnGroups(groupsDb, group => grantToRoles(group, ['admin'], [PERMISSION]), `${PERMISSION} to Admin`)

async function go () {
  const DB = require('../db.js')
  const dashboard = await grantDashboardOnGroups(new DB('groups'))
  console.log(`dashboard permission: ${dashboard.granted} group Admin role(s) updated, ${dashboard.failed} failed.`)
  if (dashboard.failed) { process.exitCode = 1 }
}

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { grantDashboardOnGroups, go }
