/**
 * The per-user "Last sync" column on the improved devices screen. Karma cannot read source text,
 * so the template and component are asserted here as files.
 */
const fs = require('fs')
const path = require('path')

const editorRoot = path.join(__dirname, '..', '..', '..', 'editor', 'src')
const screenDir = path.join(editorRoot, 'app', 'groups', 'group-improved-devices')
const template = fs.readFileSync(path.join(screenDir, 'group-improved-devices.component.html'), 'utf-8')
const component = fs.readFileSync(path.join(screenDir, 'group-improved-devices.component.ts'), 'utf-8')

const LANGUAGES = ['translation.ar.json', 'translation.es.json', 'translation.fr.json', 'translation.pt.json', 'translation.sw.json']

describe('per-user Last sync column', () => {
  it('heads a column in the users table', () => {
    expect(template).toContain("{{'Last sync'|translate}}")
  })

  it('renders the per-user value, not the device stamp', () => {
    expect(template).toContain('userLastSync(user)')
  })

  it('keeps the device-grain Last seen line', () => {
    expect(template).toContain('lastSeen(device)')
  })

  it('reads lastSync off the user, never off the inventory', () => {
    expect(component).toMatch(/userLastSync\s*\(\s*user\s*:\s*DeviceUser\s*\)/)
    const body = component.slice(component.indexOf('userLastSync'))
    expect(body.slice(0, 200)).toContain('user.lastSync')
    expect(body.slice(0, 200)).not.toContain('inventory')
  })

  it('declares lastSync on the user type', () => {
    expect(component).toMatch(/lastSync\?\s*:\s*number/)
  })

  it('labels the column with a key every translation file carries', () => {
    for (const file of LANGUAGES) {
      expect(fs.readFileSync(path.join(editorRoot, 'assets', file), 'utf-8')).toContain('"Last sync"')
    }
  })
})
