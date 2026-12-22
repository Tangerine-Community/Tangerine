#!/usr/bin/env node
// Backfill `can_manage_media` onto every group role that already has `can_access_media` (no widening).
// Safe to re-run; dry-run by default (--write). The try/catch is inside the group loop so one bad group cannot abort the sweep.
const DB = require('../db.js')

const args = process.argv.slice(2)
const write = args.includes('--write')

if (args.includes('--help')) {
  console.log('Grant can_manage_media to every group role that already has can_access_media.')
  console.log('Usage: heal-media-permission.js [--write]   (dry-run without --write)')
  process.exit()
}

async function go () {
  const groupsDb = new DB('groups')
  let rows
  try {
    rows = (await groupsDb.allDocs({ include_docs: true })).rows
  } catch (e) {
    console.log(`Could not read the groups database: ${e.message || e}`)
    process.exitCode = 1
    return
  }
  const groups = rows.map(r => r.doc).filter(d => d && Array.isArray(d.roles))
  if (groups.length === 0) {
    console.log('No group docs with roles; nothing to heal.')
    return
  }
  for (const group of groups) {
    try {
      let changed = false
      for (const role of group.roles) {
        const perms = role.permissions || []
        if (perms.includes('can_access_media') && !perms.includes('can_manage_media')) {
          if (write) { role.permissions = [...perms, 'can_manage_media'] }
          changed = true
          console.log(`${write ? 'ADD' : 'would add'} can_manage_media -> ${group._id} role "${role.role}"`)
        }
      }
      if (changed && write) {
        await groupsDb.put(group)
      } else if (!changed) {
        console.log(`unchanged ${group._id}`)
      }
    } catch (e) {
      console.log(`FAIL ${group._id}: ${e.message || e}`)
      // Keep healing the other groups, but exit non-zero so the upgrade is retried.
      process.exitCode = 1
    }
  }
}
go()
