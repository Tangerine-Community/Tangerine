#!/usr/bin/env node
'use strict'
// One command to fill a SEF Teach group and a Coach group with demo data. Run inside the container from /tangerine/server.
//   node src/scripts/sef-coach-demo-kit/demo-kit.js <teachGroupId> <coachGroupId> [--teachers N] [--coaches N] [--seed N] [--write] [--continue] [--out DIR]  (see README.md)
// Dry run unless --write. Exit 0 ok, 1 usage, 2 refusal or failed step.
const fs = require('fs')
const path = require('path')
const axios = require('axios')
const { buildPlan } = require('./plan')
const docs = require('./docs')
const { loadTemplates } = require('./templates')
const BUNDLED = require('./sef-eval-templates.json')
const { isArchived } = require('../../access-user-ids/index')

const USAGE = 'usage: node src/scripts/sef-coach-demo-kit/demo-kit.js <teachGroupId> <coachGroupId> [--teachers N] [--coaches N] [--seed N] [--write] [--continue] [--out DIR]'
const { PASSWORD } = docs
const DAY = 86400000
const HOUR = 3600000

function parseArgs(argv) {
  const o = { teachers: 50, coaches: 20, seed: 1, write: false, continue: false, out: '.' }
  const pos = []
  const flags = { '--teachers': 'teachers', '--coaches': 'coaches', '--seed': 'seed', '--out': 'out' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--write') o.write = true
    else if (a === '--continue') o.continue = true
    else if (flags[a]) {
      const v = argv[++i]
      if (v === undefined || (a !== '--out' && !/^\d+$/.test(v))) throw new Error(USAGE)
      o[flags[a]] = a === '--out' ? v : Number(v)
    } else if (a.startsWith('--')) throw new Error(USAGE)
    else pos.push(a)
  }
  // group ids go straight into URL paths
  if (pos.length !== 2 || !pos.every((g) => /^[A-Za-z0-9_-]+$/.test(g)) || o.teachers < 1 || o.coaches < 1) throw new Error(USAGE)
  return { teachGroup: pos[0], coachGroup: pos[1], teachers: o.teachers, coaches: o.coaches, seed: o.seed, write: o.write, continue: o.continue, out: o.out }
}

const inputsOf = (d) => (d.items || []).flatMap((i) => i.inputs || [])
const valueOf = (d, n) => (inputsOf(d).find((i) => i.name === n) || {}).value
class Refusal extends Error {}

// Only a 404 means "no such account"; any other status (auth, 5xx, proxy) must not be read as "free to write".
function checkAccountGate(status, username, group) {
  if (status === 404) return
  if (status === 200) throw new Refusal(`${username} already exists in ${group}; nothing written`)
  throw new Error(`could not check for ${username} in ${group}-accounts: http ${status}; nothing written`)
}

// project-placements answers ok:true even when it moved nobody or its access reconcile failed.
// `allowZero`: a stopped run being finished may have no new placements to project.
function checkProjection(body, { allowZero = false } = {}) {
  if (!(allowZero ? body.written >= 0 : body.written)) throw new Error(`project-placements: written ${body.written}, expected the placements to be projected`)}

// The chained access reconcile can lose a race with the server's own background reconcile ("Document update conflict").
// Never take the failure at its word either way: ask the server whether anything is still drifted.
async function settleReconcile(reconcile, message, log = console.log) {
  const clean = async () => { const r = await reconcile(true); return Array.isArray(r.drifted) && r.drifted.length === 0 }
  if (await clean()) return log(`access reconcile verified clean after: ${message}`)
  await reconcile(false)
  if (await clean()) return log(`access reconcile applied and verified clean after: ${message}`)
  throw new Error(`access reconcile still drifted after an apply (first failure: ${message})`)
}

// Splits items into those whose id is not in `existing` and a count of those that are.
function keepNew(items, existing, idOf) {
  const fresh = items.filter((x) => !existing.has(idOf(x)))
  return { fresh, skipped: items.length - fresh.length }
}

// Usage-log ids carry a timestamp, so a re-run never matches them by id. A teacher who already has kit usage logs
// (created by their profile id) is skipped whole instead.
function teachersWithUsage(existingDocs, profileIds) {
  const planned = new Set(profileIds)
  return new Set(existingDocs.filter((d) => d.type === 'usage-log' && d.demoSeed === 'demo-kit' && planned.has(d.createdBy)).map((d) => d.createdBy))
}

// `${studentId}|${curriculumId}` of every student-log the kit made: stamped demoSeed, or (a tablet rewrites the log
// without the stamp) pointing at a response that still carries it. Under --continue such a student gets no more evals in that form.
function studentsWithKitEvals(logs, responsesById) {
  const isKit = (l) => l.demoSeed === 'demo-kit' || (responsesById.get(valueOf(l, 'sourceResponseId')) || {}).demoSeed === 'demo-kit'
  return new Set(logs.filter(isKit).map((l) => `${l.studentId}|${l.curriculumId}`))
}

// POST /account always sets mustChangePassword true until the kit puts false, and a device that signs in inside that
// window keeps the forced-change marker. So an account that is already this profile's, active and clean is left untouched.
// Anything absent counts as "needs provisioning" (a 409 for another profile's name then surfaces from the POST).
function needsProvision(account, profileId) {
  return !(account && account.userProfileId === profileId && account.active === true && account.mustChangePassword === false)
}

// The Coach integration worker checks every node id against a location snapshot stored on its marker doc, which
// the integration module only refreshes when it is enabled. After the demo schools join the Coach list, refresh it the
// way server/src/modules/integration/index.js does on enable. Container-only modules load lazily, here.
async function refreshCoachSnapshot(coachGroup) {
  const fsx = require('/tangerine/server/node_modules/fs-extra')
  const DB = require('/tangerine/server/src/db.js')
  const { flattenLocationList, updateMarkerLocations } = require('/tangerine/server/src/modules/integration/services/install.js')
  const locations = flattenLocationList(await fsx.readJson(`/tangerine/client/content/groups/${coachGroup}/location-list.json`))
  return updateMarkerLocations(new DB(coachGroup), { locations, now: new Date().toISOString() })
}

// `refresh` is injectable so the dry-run and outcome handling can be tested without the container.
async function refreshSnapshot({ write, refresh, log = console.log }) {
  if (!write) return log('  would refresh integration location snapshot')
  const { outcome } = await refresh()
  log(outcome === 'absent'
    ? '  integration location snapshot: no marker on the Coach group (integration module not enabled); nothing to refresh'
    : `  integration location snapshot ${outcome}`)
}

// Which of `ids` already exist (and are not deleted) in the group's database.
async function existingIds(group, ids) {
  const found = new Set()
  for (let i = 0; i < ids.length; i += 500) {
    const { data } = await axios.post(`${EP}${group}/_all_docs`, { keys: ids.slice(i, i + 500) })
    data.rows.filter((r) => r.value && !r.value.deleted).forEach((r) => found.add(r.key))
  }
  return found
}

const manifest = ({ teach, coach, seed, now, written, partial }) => ({ teach, coach, seed, at: now, partial, written })

// Writes the manifest next to the account list; returns the shared file base (no extension).
function writeManifest(o, progress, partial) {
  const d = new Date(progress.now)
  const p2 = (n) => String(n).padStart(2, '0')
  const base = path.join(o.out, `demo-kit-${o.teachGroup}-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}`)
  fs.mkdirSync(o.out, { recursive: true })
  const m = manifest({ teach: o.teachGroup, coach: o.coachGroup, seed: o.seed, now: progress.now, written: progress.written, partial })
  fs.writeFileSync(`${base}.json`, JSON.stringify(m, null, 2))
  return base
}

// ---- I/O ----
const HOST = process.env.T_HOST_NAME
const EP = process.env.T_COUCHDB_ENDPOINT // trailing slash, admin credentials in the URL
const HEADERS = { Origin: `https://${HOST}`, 'X-Forwarded-Host': HOST, 'X-Forwarded-Proto': 'https' }

async function login() {
  const { data } = await axios.post('http://localhost/login', { username: process.env.T_USER1, password: process.env.T_USER1_PASSWORD }, { headers: HEADERS })
  const token = (data.data && data.data.token) || data.token
  if (!token) throw new Refusal('login returned no token')
  return axios.create({ baseURL: 'http://localhost', headers: { ...HEADERS, authorization: token }, validateStatus: () => true })
}

// Every student-log in a group, plus the responses they point at (by id).
async function readEvals(group) {
  const logs = await findAll(group, { _id: { $gt: 'student-log_', $lt: 'student-log_￿' } })
  const responseIds = [...new Set(logs.map((l) => valueOf(l, 'sourceResponseId')).filter(Boolean))]
  const responses = new Map()
  for (let i = 0; i < responseIds.length; i += 500) {
    const { data } = await axios.post(`${EP}${group}/_all_docs?include_docs=true`, { keys: responseIds.slice(i, i + 500) })
    data.rows.filter((r) => r.doc).forEach((r) => responses.set(r.doc._id, r.doc))
  }
  return { logs, responses }
}

async function findAll(group, selector) {
  const out = []
  let bookmark
  for (;;) {
    const { data } = await axios.post(`${EP}${group}/_find`, { selector, limit: 1000, bookmark })
    out.push(...data.docs)
    if (data.docs.length < 1000) return out
    bookmark = data.bookmark
  }
}

// `record` is told which docs landed after every chunk, so a later failure still knows what was written.
async function bulk(group, list, label, record) {
  let failed = []
  for (let i = 0; i < list.length; i += 200) {
    const { data } = await axios.post(`${EP}${group}/_bulk_docs`, { docs: list.slice(i, i + 200) })
    record(data.filter((r) => !r.error).map((r) => ({ _id: r.id })))
    failed = failed.concat(data.filter((r) => r.error).map((r) => `${r.id}: ${r.error} ${r.reason || ''}`))
  }
  console.log(`  ${label}: wrote ${list.length - failed.length} of ${list.length}`)
  if (failed.length) throw new Error(`${label}: ${failed.length} failed, first: ${failed.slice(0, 3).join('; ')}`)
}

const accountUrl = (group, username) => `${EP}${group}-accounts/${encodeURIComponent('account:' + username)}`

function summarise(label, res, dryRun) {
  const b = res.data || {}
  const r = b.report || {}
  console.log(`  ${label}${dryRun ? ' (dry run)' : ''}: http ${res.status} ok=${b.ok} applied=${b.applied}${b.code ? ` ${b.code} - ${b.message}` : ''}`)
  const counts = ['created', 'updated', 'unchanged', 'skipped'].filter((k) => r[k] !== undefined).map((k) => `${k}=${r[k]}`)
  if (counts.length) console.log(`    ${counts.join(' ')}`)
  const code = (x) => `${x.code}${x.field ? '/' + x.field : ''}${x.value ? '=' + x.value : ''}`
  for (const k of ['errors', 'unsafe', 'warnings']) {
    const list = (r[k] || []).map(code)
    if (list.length) console.log(`    ${k} (${list.length}): ${list.slice(0, 8).join(', ')}${list.length > 8 ? ', ...' : ''}`)
  }
  return b.ok !== false && res.status < 300
}

// ---- the run ----
// `progress` lives outside so the caller can say where a failure stopped and what was written by then.
async function run(o, progress) {
  const { now, written } = progress // `now` is the only clock read; every event time below is now minus a relative age
  const plan = buildPlan(o)
  const { teachGroup: teach, coachGroup: coach, write } = o
  const dryRun = !write
  const note = (kind, list) => { (written[kind] = written[kind] || []).push(...list.map((d) => d._id)) }
  const api = await login()
  const must = (res, label) => {
    if (res.status >= 300 || (res.data && res.data.ok === false)) throw new Error(`${label}: http ${res.status} ${JSON.stringify(res.data).slice(0, 400)}`)
    return res.data
  }
  const roster = async (group, endpoint, rows, options) => {
    const res = await api.post(`/api/v1/${group}/roster/${endpoint}`, { rows, options: { dryRun, ...options } })
    const ok = summarise(`${group} ${endpoint}`, res, dryRun)
    if (write && !ok) throw new Error(`${group} roster/${endpoint} did not apply`)
    if (write) note('roster-import', [{ _id: `${group} ${endpoint}` }])
    return res.data
  }

  console.log(`demo-kit ${write ? 'WRITE' : 'DRY RUN'}: ${plan.teachers.length} teachers, ${plan.coaches.length} coaches, ${plan.students.length} students; teach=${teach} coach=${coach}`)

  // 1. refusals, before anything is written
  progress.step = '1: refusal checks'
  const first = plan.teachers[0].username
  // --continue finishes a stopped run, so the first teacher's account is expected to exist
  if (!o.continue) checkAccountGate((await axios.get(accountUrl(teach, first), { validateStatus: () => true })).status, first, teach)
  // eval templates ship with the kit (sef-eval-templates.json), so an empty Teach group works
  const templates = loadTemplates(BUNDLED)
  const formIds = [...new Set(plan.students.flatMap((s) => [s.awaliForm, s.targetForm]))]
  const missing = formIds.filter((f) => !(templates.get(f) || []).length)
  if (missing.length) throw new Error(`sef-eval-templates.json has no template for: ${missing.join(', ')}; re-run extract-templates.js`)
  console.log(`1. clear to continue; templates per form: ${formIds.map((f) => `${f.slice(5, 13)}=${templates.get(f).length}`).join(' ')}`)

  // 2-3. locations, teachers, classes, students (the server's own importers)
  progress.step = '2-3: roster imports'
  console.log('2-3. roster imports')
  await roster(teach, 'schools', docs.orgRows(plan), {})
  await roster(coach, 'schools', docs.orgRows(plan, { withTeachers: true }), {})
  await refreshSnapshot({ write, refresh: () => refreshCoachSnapshot(coach) })
  await roster(teach, 'teachers', docs.teacherRows(plan), { accountMode: 'create' })
  await roster(teach, 'classes', docs.classRows(plan), { year: '2026', term: '1' })
  await roster(teach, 'students', docs.studentRows(plan), {})

  if (!write) {
    const groupEvals = plan.students.reduce((n, s) => n + s.groupEvals.length, 0)
    console.log(`Would also write: ${plan.teachers.length + plan.coaches.length} accounts, ${plan.students.length} awali evals (x2 docs), ${plan.students.length} placements, ` +
      `${groupEvals} current-group evals (x2 docs), ${plan.teachers.length * 24} usage docs, ${plan.coaches.length} coach scopes. Nothing written; add --write.`)
    return
  }

  // 4. read back what the importers made
  progress.step = '4: read back'
  const profiles = new Map((await findAll(teach, { rosterTeacher: true })).map((p) => [p.sisId, p]))
  const classes = await findAll(teach, { rosterClass: true })
  const cores = new Map((await findAll(teach, { rosterStudentCore: true })).map((c) => [c.sisId, c]))
  console.log(`4. read back ${profiles.size} teacher profiles, ${classes.length} classes, ${cores.size} student cores`)

  // 5. accounts, trust, no forced password change
  progress.step = '5: teacher accounts'
  // -> true when the account was created or reset, false when an existing clean one was kept (trust is ensured either way)
  const provision = async (group, profile, username) => {
    const url = accountUrl(group, username)
    const res = await axios.get(url, { validateStatus: () => true })
    if (res.status !== 200 && res.status !== 404) throw new Error(`read account ${username}: http ${res.status}`)
    if (!needsProvision(res.status === 200 ? res.data : undefined, profile._id)) {
      must(await api.post(`/app/${group}/user/${profile._id}/trust`, { trustState: 'trusted' }), `trust ${username}`)
      return false
    }
    must(await api.post(`/app/${group}/user/${profile._id}/account`, { username, password: PASSWORD }), `account ${username}`)
    note(`account:${group}`, [{ _id: `account:${username}` }])
    must(await api.post(`/app/${group}/user/${profile._id}/trust`, { trustState: 'trusted' }), `trust ${username}`)
    const { data: acct } = await axios.get(url)
    await axios.put(url, { ...acct, mustChangePassword: false })
    return true
  }
  let created = 0
  const kept = []
  for (const t of plan.teachers) {
    const p = profiles.get(t.username)
    if (!p) throw new Error(`no teacher profile for ${t.username} after import`)
    if (await provision(teach, p, t.username)) created++
    else kept.push(t.username)
  }
  console.log(`5. teacher accounts created ${created}, kept ${plan.teachers.length - created}; all trusted, mustChangePassword=false`)
  if (kept.length) console.log(`  kept existing accounts (password NOT reset, CSV may be wrong): ${kept.join(', ')}`)

  // 6. evals, placements, usage. Everything is built before anything is written.
  progress.step = '6: evals, placements, usage'
  const classOf = (profile, groupNode) => liveClassOf(classes, profile, groupNode)
  // under --continue a student who already has a placement keeps their Awali eval and placement
  const placed = o.continue ? new Set((await findAll(teach, { type: 'placement-log', demoSeed: 'demo-kit' })).map((d) => d.studentId)) : new Set()
  const awaliPairs = []
  const placements = []
  const groupPairs = []
  let alreadyPlaced = 0
  let dupSkipped = 0
  let kitSkipped = 0
  const kitEvals = o.continue ? studentsWithKitEvals(...Object.values(await readEvals(teach))) : new Set()
  plan.students.forEach((s, i) => {
    const profile = profiles.get(s.teacher)
    const core = cores.get(s.sourcedId)
    const from = profile && classOf(profile, s.awaliGroupNode)
    const to = profile && classOf(profile, s.targetGroupNode)
    if (!core || !from || !to) throw new Error(`student ${s.sourcedId} (${s.teacher}): missing ${!core ? 'core ' : ''}${!from ? s.awaliGroupNode + ' class ' : ''}${!to ? s.targetGroupNode + ' class' : ''}`)
    const hours = ((i % 4) + 1) * HOUR // a few hours off the day boundary, fixed per student
    const label = valueOf(templates.get(s.targetForm)[0].log, 'sourceCurriculumLabel')
    const awaliAt = now - s.awaliDaysAgo * DAY - hours
    if (placed.has(core._id)) alreadyPlaced++
    else {
      awaliPairs.push(docs.evalDocs({
        studentCore: core, klass: from, teacherProfileId: profile._id, template: templates.get(s.awaliForm)[i % templates.get(s.awaliForm).length],
        formId: s.awaliForm, score: s.awaliScore, at: awaliAt, groupId: teach, moveTo: s.targetForm, moveToLabel: label
      }))
      placements.push(docs.placementDoc({ student: core, fromClass: from, toClass: to, teacherProfileIds: [profile._id], at: awaliAt + 60000, seq: i }))
    }
    // a student log id is student+form+item, so one student's evals in a form must use different items
    const list = templates.get(s.targetForm)
    const usedItems = new Set()
    // under --continue a student whose evals in this form are already kit-made gets no more
    if (kitEvals.has(`${core._id}|${s.targetForm}`)) { kitSkipped += s.groupEvals.length; return }
    s.groupEvals.forEach((e, k) => {
      const template = [...list.slice((i + k) % list.length), ...list.slice(0, (i + k) % list.length)].find((t) => !usedItems.has(t.log.itemId))
      if (!template) { dupSkipped++; return }
      usedItems.add(template.log.itemId)
      groupPairs.push(docs.evalDocs({ studentCore: core, klass: to, teacherProfileId: profile._id, template, formId: s.targetForm, score: e.score, at: now - e.daysAgo * DAY - hours, groupId: teach }))
    })
  })
  const usageDone = o.continue ? teachersWithUsage(await findAll(teach, { type: 'usage-log', demoSeed: 'demo-kit' }), plan.teachers.map((t) => profiles.get(t.username)._id)) : new Set()
  const allUsage = plan.teachers.flatMap((t, i) => {
    const p = profiles.get(t.username)
    if (usageDone.has(p._id)) return []
    const k = classes.find((c) => (c.teacherProfileIds || []).includes(p._id))
    return docs.usageDocs({ teacherProfileId: p._id, location: k.location, days: pickDays(o.seed * 1000 + i), now })
  })
  // under --continue skip what is already there. Eval pairs are keyed by their student-log id (student+form+item, stable
  // across runs); the response id and usage ids carry a timestamp, so a usage doc is only recognised if its exact id exists.
  const logId = (pair) => pair.log._id
  const have = o.continue ? await existingIds(teach, [...awaliPairs.map(logId), ...groupPairs.map(logId), ...allUsage.map((d) => d._id)]) : new Set()
  const a = keepNew(awaliPairs, have, logId)
  const g = keepNew(groupPairs, have, logId)
  const u = keepNew(allUsage, have, (d) => d._id)
  if (o.continue) console.log(`  skipped existing: awali evals ${alreadyPlaced + a.skipped}, placements ${alreadyPlaced}, current-group evals ${g.skipped + kitSkipped}, usage logs ${u.skipped}, usage teachers ${usageDone.size}`)
  const awali = a.fresh.flatMap((x) => [x.response, x.log])
  const groupDocs = g.fresh.flatMap((x) => [x.response, x.log])
  const usage = u.fresh
  const seen = new Set()
  for (const d of [...awali, ...placements, ...groupDocs, ...usage]) {
    if (seen.has(d._id)) throw new Error(`duplicate doc id ${d._id}`)
    seen.add(d._id)
  }
  await bulk(teach, awali, 'awali evals', (ok) => note('awali-eval-response+student-log', ok))
  await bulk(teach, placements, 'placements', (ok) => note('placement-log', ok))
  const projected = must(await api.post(`/api/v1/${teach}/roster/project-placements`, { dryRun: false }), 'project-placements')
  console.log(`  project-placements: written=${projected.written} reconcile=${JSON.stringify(projected.accessReconcile || null)}`)
  checkProjection(projected, { allowZero: placements.length === 0 })
  if (projected.accessReconcile && projected.accessReconcile.failed) {
    const reconcile = async (dryRun) => must(await api.post(`/api/v1/${teach}/roster/reconcile-access`, { dryRun }), `reconcile-access dryRun=${dryRun}`)
    await settleReconcile(reconcile, projected.accessReconcile.message)
  }
  await bulk(teach, groupDocs, 'current-group evals', (ok) => note('eval-response+student-log', ok))
  await bulk(teach, usage, 'usage logs', (ok) => note('usage-log', ok))
  console.log(`6. done${dupSkipped ? `; ${dupSkipped} current-group evals skipped (form has too few distinct items)` : ''}`)

  // 7. coach group
  progress.step = '7: coach group'
  await roster(coach, 'teachers', docs.coachRows(plan), { accountMode: 'create' })
  const { applyCoachScope } = require('./coach-scope')
  const coachProfiles = new Map((await findAll(coach, { rosterTeacher: true })).map((p) => [p.sisId, p]))
  let coachesCreated = 0
  for (const c of plan.coaches) {
    const p = coachProfiles.get(c.username)
    if (!p) throw new Error(`no coach profile for ${c.username} after import`)
    if (await provision(coach, p, c.username)) coachesCreated++
    const r = await applyCoachScope({ coachGroup: coach, profile: p, schoolIds: c.schoolIds, write: true })
    if (!r.ok) throw new Error(`coach scope ${c.username}: ${r.problem}`)
  }
  console.log(`7. coach accounts created ${coachesCreated}, kept ${plan.coaches.length - coachesCreated}; all trusted and scoped`)

  // 8. what was made
  progress.step = '8: manifest'
  const base = writeManifest(o, progress, false)
  fs.writeFileSync(`${base}.csv`, docs.accountsCsv(plan) + '\n')
  console.log(`8. wrote ${base}.csv and ${base}.json`)
}

// 8 distinct days within the last 14, from a seeded shuffle so a re-run picks the same days
function pickDays(seed) {
  let a = seed >>> 0
  const next = () => (a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296
  const all = Array.from({ length: 14 }, (_, i) => i)
  for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [all[i], all[j]] = [all[j], all[i]] }
  return all.slice(0, 8)
}

if (require.main === module) {
  let opts
  try { opts = parseArgs(process.argv.slice(2)); buildPlan(opts) } catch (e) { console.error(e.message); process.exit(1) }
  const progress = { now: Date.now(), step: '0: start', written: {} }
  run(opts, progress).then(() => process.exit(0), (e) => {
    console.error(e instanceof Refusal ? `REFUSED: ${e.message}` : `FAILED: ${e.response ? JSON.stringify(e.response.data) : e.message}`)
    console.error(`stopped during step ${progress.step}`)
    if (opts.write && Object.keys(progress.written).length) {
      try { console.error(`partial manifest (ids written so far): ${writeManifest(opts, progress, true)}.json`) } catch (m) { console.error(`could not write the partial manifest: ${m.message}`) }
    }
    process.exit(2)
  })
}

/** The teacher's unarchived class in a group node. Either archive flag (`isArchived`) retires a class. */
function liveClassOf (classes, profile, groupNode) {
  return classes.find((c) => !isArchived(c) && c.groupNodeId === groupNode && (c.teacherProfileIds || []).includes(profile._id))
}

module.exports = { liveClassOf, parseArgs, checkAccountGate, checkProjection, manifest, settleReconcile, keepNew, teachersWithUsage, studentsWithKitEvals, readEvals, needsProvision, refreshSnapshot }
