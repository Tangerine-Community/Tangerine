// Gives one coach a TWO-WAY sync scope on each school and writes the same schools onto the profile's
// `assigned_schools` group. Runs inside the container (absolute server paths); modules load lazily so a spec can require this file.
// Body of scratchpad/demo-seed/coach-scopes.js lines 203-257, one coach per call.
const SRC = '/tangerine/server/src'
const GROUP = 'assigned_schools'

// The profile's repeating school group -- one shape for the kit and the roster import (school-list.js).
const { withSchoolList: withAssignedSchools } = require('../../modules/roster/services/school-list')

// -> { ok, scope, rows, problem? }. `write` false only resolves and checks; true also writes and reads both back.
async function applyCoachScope({ coachGroup, profile, schoolIds, write }) {
  const PouchDB = require('pouchdb')
  const { readList } = require(`${SRC}/modules/roster/services/location-store`)
  const { indexLocations, resolvePath } = require(`${SRC}/modules/roster/services/students`)
  const { writeUserSync, devicesDb, trustDocId } = require(`${SRC}/routes/device-credential-issue`)

  const list = await readList(coachGroup)
  if (!list) return { ok: false, scope: [], rows: 0, problem: `${coachGroup} has no location list` }
  const index = indexLocations(list)
  const scope = []
  const missing = []
  for (const id of schoolIds) {
    const path = resolvePath(index, id)
    if (!path) { missing.push(id); continue }
    scope.push({ locationListId: list.id, path: path.map((n) => ({ level: n.level, value: n.id, label: n.label })), direction: 'both', subtree: true, collectedAt: false })
  }
  if (missing.length) return { ok: false, scope, rows: 0, problem: `schools not on coach list: ${missing.join(' ')}` }

  const db = new PouchDB(`${process.env.T_COUCHDB_ENDPOINT}${coachGroup}`, { skip_setup: true })
  // the account and trust calls may have touched the profile since the caller read it, so edit the current revision
  const fresh = write ? await db.get(profile._id) : profile
  const updated = withAssignedSchools(JSON.parse(JSON.stringify(fresh)), scope.map((e) => e.path))
  if (!updated) return { ok: false, scope, rows: 0, problem: `profile form has no "${GROUP}" input` }
  if (!write) return { ok: true, scope, rows: scope.length }

  await writeUserSync(coachGroup, profile._id, scope)
  await db.put(updated)
  // writeUserSync logs and swallows a failed put, so read both back.
  const stored = (await devicesDb(coachGroup).get(trustDocId(profile._id))).syncScope || []
  const rows = (await db.get(profile._id)).items.flatMap((i) => i.inputs).filter((n) => /^assigned_schools\.\d+\.school$/.test(n.name))
  const ok = stored.length === scope.length && stored.every((e) => e.direction === 'both') && rows.length === scope.length
  return { ok, scope: stored, rows: rows.length, problem: ok ? undefined : `stored scope ${stored.length}, rows ${rows.length}, expected ${scope.length}` }
}

module.exports = { applyCoachScope, withAssignedSchools }
