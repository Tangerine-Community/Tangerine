/**
 * The Sync scope page note for an open group says what the server does: only the user's own records
 * sync, and saved locations apply once the group is closed. Every editor translation carries it.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', 'editor', 'src')
const NOTE = "This group is open: only this user's own records sync. These locations are saved and apply once you close the group."
const OLD = 'This group is open: these locations are kept but do not limit what this user syncs while the group stays open.'
const LANGS = ['ar', 'es', 'fr', 'pt', 'sw']

describe('Sync scope page: open-group note', () => {
  const html = fs.readFileSync(path.join(ROOT, 'app', 'groups', 'group-user-sync-scope', 'group-user-sync-scope.component.html'), 'utf8')

  it('shows the note that matches the server rule', () => {
    expect(html).toContain(NOTE)
    expect(html).not.toContain(OLD)
  })

  it.each(LANGS)('translation.%s.json translates the note and drops the old one', (lang) => {
    const t = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', `translation.${lang}.json`), 'utf8'))
    expect(typeof t[NOTE]).toBe('string')
    expect(t[NOTE].trim().length).toBeGreaterThan(0)
    expect(t[NOTE]).not.toBe(NOTE)
    expect(t[OLD]).toBeUndefined()
  })
})
