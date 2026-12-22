#!/usr/bin/env node

// Prove the teacher import end to end in its own three throwaway databases; never point it at a group.
//   docker exec -w /tangerine/server tangerine-spi node src/scripts/prove-teacher-import.js

const axios = require('axios')
const bcrypt = require('bcryptjs')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
const GROUP = 'roster-teacher-import-proof'
const URLS = [`${COUCH}/${GROUP}`, `${COUCH}/${GROUP}-accounts`, `${COUCH}/${GROUP}-devices`]

const PouchDB = require('pouchdb')
PouchDB.plugin(require('pouchdb-find'))

const { importTeachers } = require('../modules/roster/services/teachers')
const { putTemplate } = require('../modules/roster/services/template-store')
const { ensureServiceAccount, SERVICE_ACCOUNT_ID } = require('../modules/roster/services/service-account')
const { installGuard } = require('../security/validate-doc-update.js')
const { accountDocId } = require('../routes/group-accounts.js')
const { trustDocId } = require('../routes/device-credential-issue.js')

const LOCATION_LIST = {
  locationsLevels: ['Region', 'District', 'School'],
  locations: {
    TZ54: {
      id: 'TZ54', label: 'Kaskazini Pemba', level: 'Region', parent: '', children: {
        TZ540112: {
          id: 'TZ540112', label: 'WETE', level: 'District', parent: 'TZ54', children: {
            SKMMS265: { id: 'SKMMS265', label: 'BOPWE', level: 'School', parent: 'TZ540112', children: {} }
          }
        }
      }
    }
  }
}

const PROFILE_TEMPLATE = {
  form: { id: 'user-profile' },
  type: 'response',
  collection: 'TangyFormResponse',
  items: [{
    id: 'item-1',
    inputs: [
      { name: 'name', value: '' },
      { name: 'username', value: '' },
      { name: 'phone', value: '' },
      { name: 'location', value: [] }
    ]
  }]
}

// Usernames are COLUMNS. The default mode refuses a row without one, because no algorithm can be told
// which of two similarly-named people a login belongs to.
const rows = [
  { sourcedId: 'T-A', name: 'Aisha Said Abdalla', username: 'aisha.abdalla', phone: '0777123456', school: 'SKMMS265' },
  { sourcedId: 'T-J', name: 'Juma Ali Bakari', username: 'juma.bakari', phone: '0777654321', school: 'SKMMS265' }
]

let failures = 0
function check (label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) console.log(`      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`)
}

const dropAll = () => Promise.all(URLS.map(url => axios.delete(url).catch(() => {})))

async function main () {
  if (!COUCH) throw new Error('T_COUCHDB_ENDPOINT is not set')
  await dropAll()
  await axios.put(URLS[0])
  const db = new PouchDB(URLS[0])
  const accounts = new PouchDB(URLS[1])
  const devices = new PouchDB(URLS[2])

  await installGuard(db)
  await ensureServiceAccount(db, GROUP)
  await putTemplate(db, 'user-profile', PROFILE_TEMPLATE, { formHtml: '<x>', releaseUuid: 'r1' })

  // `accountMode: 'create'` is opted into here. The product default issues NO logins; the block near the
  // end proves that, and everything before it is about the mode that does.
  const run = (options, theseRows = rows) => importTeachers(db, {
    rows: theseRows,
    options: Object.assign({ accountMode: 'create' }, options),
    locationList: LOCATION_LIST,
    groupId: GROUP,
    actor: { username: 'prover' }
  })

  // --- the dry run names the logins and writes nothing ----------------------------------------------
  const dry = await run({ dryRun: true })
  check('dry run reports two creations', dry.report.created, 2)
  check('dry run names every username it would create',
    dry.accounts.map(a => `${a.sourcedId}:${a.username}:${a.action}`),
    ['T-A:aisha.abdalla:created', 'T-J:juma.bakari:created'])
  check('dry run writes nothing', dry.applied, false)
  check('dry run returns no password', dry.issuedCredentials, undefined)
  // The accounts database DOES get created by a dry run -- reading it creates it (see the note in
  // `usernameAvailability`) -- so the claim to prove is that no ACCOUNT exists, and that the database it
  // created carries the `_admin`-only pin rather than CouchDB's default.
  check('dry run creates no account', (await accounts.allDocs()).rows.filter(r => !r.id.startsWith('_')).length, 0)
  check('the accounts database it touched is pinned to _admin',
    (await accounts.get('_security')).members, { roles: ['_admin'] })

  // --- apply ----------------------------------------------------------------------------------------
  const applied = await run({ dryRun: false })
  check('applying completes two rows', applied.written, 2)
  check('two credentials were issued', applied.issuedCredentials.length, 2)

  const profiles = (await db.find({ selector: { rosterTeacher: true }, limit: 99 })).docs
  check('CouchDB holds two profiles', profiles.length, 2)
  const aisha = profiles.find(p => p.sisId === 'T-A')
  check('the profile is attributable to the service account', aisha.createdBy, SERVICE_ACCOUNT_ID)
  check('the profile is NOT roster-owned -- a teacher edits her own', aisha.rosterOwned, undefined)
  check('the profile carries the full location path', aisha.location,
    { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' })
  check('the username is visible on the profile',
    aisha.items[0].inputs.find(i => i.name === 'username').value, 'aisha.abdalla')
  check('the row\'s other fields landed', aisha.items[0].inputs.find(i => i.name === 'phone').value, '0777123456')

  // --- the credential is real ------------------------------------------------------------------------
  const issued = applied.issuedCredentials.find(c => c.sourcedId === 'T-A')
  const account = await accounts.get(accountDocId(issued.username))
  check('the account is bound to the profile', account.userProfileId, aisha._id)
  check('the account carries no server rights', account.role, 'tablet-user')
  check('the account is active', account.active, true)
  check('THE PASSWORD SHOWN TO THE OPERATOR ACTUALLY WORKS',
    await bcrypt.compare(issued.password, account.passwordHash), true)
  check('a wrong password does not', await bcrypt.compare(issued.password + 'x', account.passwordHash), false)
  check('MUST-CHANGE IS SET -- the first password is a delivery mechanism, not a secret',
    account.mustChangePassword, true)

  // --- the credential is nowhere else ---------------------------------------------------------------
  const audit = await db.get(`roster-run:${applied.importRunId}`)
  check('the audit document records the run', audit.entity, 'teachers')
  check('the audit document contains NO password', JSON.stringify(audit).includes(issued.password), false)
  check('the profile contains no password', JSON.stringify(aisha).includes(issued.password), false)

  // --- trust ----------------------------------------------------------------------------------------
  const trust = await devices.get(trustDocId(aisha._id))
  check('trust lands UNCONFIRMED by default', trust.syncTrustState, 'unconfirmed')
  // The scope RECORDS the school and GRANTS nothing. A `down` entry here would move this teacher off
  // "my records + assigned to me" and hand her the whole school, so the direction is the assertion.
  check('the school is recorded on the scope', (trust.syncScope[0].path.slice(-1)[0] || {}).value, 'SKMMS265')
  check('THE SCOPE GRANTS NO DOWNLOAD -- it is upload-only until an admin promotes it',
    trust.syncScope.filter(e => e.direction === 'down' || e.direction === 'both').length, 0)

  // --- the guard admits a device write to a PROFILE (the negative half) ----------------------------
  const validator = new Function('return ' + (await db.get('_design/roster-guard')).validate_doc_update)()
  let admitted = true
  try {
    validator(Object.assign({}, aisha, { phone: 'changed' }), aisha, { name: 'teacher', roles: ['tablet-user'] })
  } catch (e) { admitted = false }
  check('a device MAY write a teacher profile -- the guard is for student cores', admitted, true)

  // --- re-importing is safe -------------------------------------------------------------------------
  const again = await run({ dryRun: false })
  check('a second identical import changes nothing', { unchanged: again.report.unchanged, applied: again.applied },
    { unchanged: 2, applied: false })
  const stillSame = await accounts.get(accountDocId(issued.username))
  check('a re-import does NOT rotate a working password', stillSame.passwordHash, account.passwordHash)

  // --- trust never regresses ------------------------------------------------------------------------
  const promoted = await devices.get(trustDocId(aisha._id))
  promoted.syncTrustState = 'trusted'
  await devices.put(promoted)
  await run({ dryRun: false, trustState: 'unconfirmed' })
  check('A RE-IMPORT DOES NOT REVOKE TRUST AN ADMIN GRANTED',
    (await devices.get(trustDocId(aisha._id))).syncTrustState, 'trusted')

  const blockedDoc = await devices.get(trustDocId(aisha._id))
  blockedDoc.syncTrustState = 'blocked'
  await devices.put(blockedDoc)
  await run({ dryRun: false, trustState: 'trusted' })
  check('A RE-IMPORT DOES NOT UNBLOCK A BLOCKED USER',
    (await devices.get(trustDocId(aisha._id))).syncTrustState, 'blocked')

  let refusedBlockImport = false
  try { await run({ dryRun: true, trustState: 'blocked' }) } catch (e) { refusedBlockImport = e.code === 'TRUST_STATE_NOT_IMPORTABLE' }
  check('an import cannot ask to block anybody', refusedBlockImport, true)

  // --- a username belonging to somebody else is refused ---------------------------------------------
  const collide = await run({ dryRun: false }, [
    { sourcedId: 'T-NEW', name: 'Different Person', username: 'aisha.abdalla', school: 'SKMMS265' }
  ])
  check('a new row cannot take an existing teacher\'s login',
    collide.report.errors.map(e => e.code), ['SOURCED_ID_MISMATCH'])
  check('and that row issued no credential', (collide.issuedCredentials || []).length, 0)
  check('and it did NOT relabel the existing teacher', (await db.get(aisha._id)).sisId, 'T-A')
  const untouched = await accounts.get(accountDocId('aisha.abdalla'))
  check('the existing account was not rebound', untouched.userProfileId, aisha._id)

  // --- a username the file changes is refused, not applied -------------------------------------------
  const renamed = await run({ dryRun: true }, [
    { sourcedId: 'T-A', name: 'Aisha Said Abdalla', username: 'a.abdalla', school: 'SKMMS265' }
  ])
  check('a rename is refused', renamed.report.errors.map(e => e.code), ['USERNAME_WOULD_CHANGE'])

  // --- a username is a column, not a computation ----------------------------------------------------
  const nameless = await run({ dryRun: true }, [
    { sourcedId: 'T-NONAME', name: 'Somebody With No Login Column', school: 'SKMMS265' }
  ])
  check('a row without a username column is refused by default',
    nameless.report.errors.map(e => e.code), ['USERNAME_NOT_SUPPLIED'])

  // --- self-registration: profiles and trust, no logins ---------------------------------------------
  const selfRows = [{ sourcedId: 'T-S', name: 'Self Registering Teacher', school: 'SKMMS265' }]
  const before = (await accounts.allDocs()).rows.filter(r => !r.id.startsWith('_')).length
  // No `accountMode` at all: this is what an operator who changed nothing gets.
  const selfReg = await run({ dryRun: false, accountMode: undefined }, selfRows)
  check('a file with no usernames imports cleanly when no logins are issued',
    { errors: selfReg.report.errors.length, written: selfReg.written }, { errors: 0, written: 1 })
  const selfProfile = (await db.find({ selector: { sisId: 'T-S' }, limit: 9 })).docs[0]
  check('the profile exists', !!selfProfile, true)
  check('NO account was created for her -- she chooses her own name and password',
    (await accounts.allDocs()).rows.filter(r => !r.id.startsWith('_')).length, before)
  check('her username input is empty rather than blank-but-set',
    selfProfile.items[0].inputs.find(i => i.name === 'username').value, '')
  check('but she IS trusted, so claiming the profile is all that is left',
    (await devices.get(trustDocId(selfProfile._id))).syncTrustState, 'unconfirmed')

  // --- a first password taken from a column ---------------------------------------------------------
  const fromPhone = await run({ dryRun: false, passwordFrom: 'phone' }, [
    { sourcedId: 'T-P', name: 'Phone Password Teacher', username: 'phone.teacher', phone: '0777999888', school: 'SKMMS265' }
  ])
  const phoneCred = (fromPhone.issuedCredentials || [])[0]
  check('the issued password IS the phone number', phoneCred && phoneCred.password, '0777999888')
  const phoneAccount = await accounts.get(accountDocId('phone.teacher'))
  check('and it verifies against the stored hash',
    await bcrypt.compare('0777999888', phoneAccount.passwordHash), true)
  check('it still must be changed at first sign-in', phoneAccount.mustChangePassword, true)
  const phoneAudit = await db.get(`roster-run:${fromPhone.importRunId}`)
  check('the audit records the mode but not the password',
    { from: phoneAudit.passwordFrom, leaks: JSON.stringify(phoneAudit).includes('0777999888') },
    { from: 'phone', leaks: false })

  await dropAll()
  console.log(failures === 0
    ? '\nAll checks passed. Databases dropped.'
    : `\n${failures} check(s) FAILED. Databases dropped.`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(e => {
  console.error('FAILED: ' + (e.response ? JSON.stringify(e.response.data) : e.message))
  console.error(e.stack)
  dropAll().then(() => process.exit(1))
})
