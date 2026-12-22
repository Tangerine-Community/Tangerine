/**
 * The editor names the three sync levels the same way on Sync setup, the Sync scope page, the
 * device list and the approval popup: Upload only, Upload + download own records, Upload + download
 * by location. Every editor translation carries the new labels and drops the old ones.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', 'editor', 'src')
const GROUPS = path.join(ROOT, 'app', 'groups')
const read = (...p) => fs.readFileSync(path.join(GROUPS, ...p), 'utf8')
const LANGS = ['ar', 'es', 'fr', 'pt', 'sw']

const NEW = [
  'Upload only',
  'Upload + download own records',
  'Upload + download by location',
  'Not confirmed — upload only',
  'Confirmed — upload only',
  'Confirmed — upload + download own records',
  'Confirmed — upload + download by location',
  'upload only',
  'download own records',
  'upload + download by location',
  'Locations (upload only):',
  'Are you sure you want to revoke this user? Nothing uploads or downloads until you confirm them again. Their records stay on the tablet.',
  'Are you sure you want to revoke this user? Uploads and downloads stop. In an open group, they can upload again if they use "Sign in on this device" on the tablet. Their records stay on the tablet.'
]
const OLD = [
  'Send only',
  'Two-way — Own records only',
  'Two-way — Full (by location)',
  'Not confirmed — sends records only',
  'Confirmed — sends records only',
  'Confirmed — sends records, gets own records back',
  'Confirmed — two-way',
  'Sends records · gets own records back',
  'Sends records only',
  'sends records',
  'gets own records back',
  "Revoking trust status for this account means that they won't be able to download data according to their scope. Are you sure you want to continue?",
  'Locations (records sent only):'
]

describe('Editor sync level wording', () => {
  const setup = read('group-sync-setup', 'group-sync-setup.component.html')
  const scope = read('group-user-sync-scope', 'group-user-sync-scope.component.html')
  const scopeTs = read('group-user-sync-scope', 'group-user-sync-scope.component.ts')
  const devicesHtml = read('group-improved-devices', 'group-improved-devices.component.html')
  const devicesTs = read('group-improved-devices', 'group-improved-devices.component.ts')
  const confirmTs = read('group-improved-devices', 'trust-confirm.ts')
  const all = [setup, scope, scopeTs, devicesHtml, devicesTs, confirmTs].join('\n')

  it('Sync setup offers the three levels by their new names', () => {
    expect(setup).toContain(`value="upload">{{'Upload only'|translate}}`)
    expect(setup).toContain(`value="own">{{'Upload + download own records'|translate}}`)
    expect(setup).toContain(`value="full">{{'Upload + download by location'|translate}}`)
  })

  it('the Sync scope page direction choices use the new names', () => {
    expect(scope).toContain(`value="up">{{'Upload only'|translate}}`)
    expect(scope).toContain(`value="both">{{'Upload + download by location'|translate}}`)
    expect(scope).not.toContain(`value="both">{{'Two-way'|translate}}`)
  })

  it.each(OLD)('no page still shows "%s"', (old) => {
    expect(all).not.toContain(`'${old}'`)
  })

  it.each(LANGS)('translation.%s.json translates every new label and drops the old ones', (lang) => {
    const t = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', `translation.${lang}.json`), 'utf8'))
    for (const key of NEW) {
      expect([key, typeof t[key]]).toEqual([key, 'string'])
      expect(t[key].trim().length).toBeGreaterThan(0)
    }
    for (const key of OLD) { expect([key, t[key]]).toEqual([key, undefined]) }
  })
})
