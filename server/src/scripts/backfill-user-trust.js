#!/usr/bin/env node

// Copy trust and scope still stamped on user-profile docs into the server-only trust store, once (rc-5 upgrade).
//   backfill-user-trust.js <groupId> [--write]   dry run unless --write; prints one JSON line per entry.
// Profile trust is copied only when the store has none. A profile scope is copied only for a user the store trusts.

/** The entries for one user. Pure, for the tests. */
function planUserBackfill ({ userProfileId, storeTrust, storeSync, legacyTrust, legacyScope }) {
  const out = []
  const entry = (kind, action, value, reason) => out.push({ userProfileId, kind, action, value, reason })
  if (legacyTrust && !storeTrust) entry('trust', 'write', legacyTrust, 'trust-from-profile')
  if (legacyScope && !storeSync) {
    if (storeTrust === 'trusted') entry('scope', 'write', legacyScope, 'scope-from-profile')
    else entry('scope', 'skip', legacyScope, 'scope-of-untrusted-user')
  }
  return out
}

function defaultDeps () {
  const dci = require('../routes/device-credential-issue.js')
  const { readUserProfiles } = require('../util/read-user-profiles.js')
  const PouchDB = require('pouchdb')
  return {
    readUserProfiles: (groupId) => readUserProfiles(new PouchDB(`${process.env.T_COUCHDB_ENDPOINT}${groupId}`), groupId),
    readUserTrust: dci.readUserTrust,
    readUserSync: dci.readUserSync,
    readLegacyProfileTrust: dci.readLegacyProfileTrust,
    readLegacyProfileScope: dci.readLegacyProfileScope,
    writeUserTrust: dci.writeUserTrust,
    writeUserSync: dci.writeUserSync
  }
}

async function backfillGroup (groupId, write, deps = defaultDeps()) {
  const profiles = await deps.readUserProfiles(groupId)
  const entries = []
  for (const p of profiles) {
    const id = p._id
    entries.push(...planUserBackfill({
      userProfileId: id,
      storeTrust: await deps.readUserTrust(groupId, id),
      storeSync: await deps.readUserSync(groupId, id),
      legacyTrust: await deps.readLegacyProfileTrust(groupId, id),
      legacyScope: await deps.readLegacyProfileScope(groupId, id)
    }))
  }
  let written = 0
  if (write) {
    for (const e of entries.filter(e => e.action === 'write')) {
      if (e.kind === 'trust') await deps.writeUserTrust(groupId, e.userProfileId, e.value)
      else await deps.writeUserSync(groupId, e.userProfileId, e.value.syncScope, e.value.syncCreatedByMe)
      written++
    }
  }
  const count = (a) => entries.filter(e => e.action === a).length
  return { groupId, profiles: profiles.length, write: count('write'), skip: count('skip'), written, entries }
}

if (require.main === module) {
  const [groupId] = process.argv.slice(2).filter(a => !a.startsWith('--'))
  const write = process.argv.includes('--write')
  if (!groupId) { console.error('usage: backfill-user-trust.js <groupId> [--write]'); process.exit(2) }
  backfillGroup(groupId, write).then(report => {
    for (const e of report.entries) console.log(JSON.stringify(e))
    const { entries, ...summary } = report
    console.log(JSON.stringify({ ...summary, mode: write ? 'write' : 'dry-run' }))
  }).catch(e => { console.error(e); process.exit(1) })
}

module.exports = { planUserBackfill, backfillGroup }
