const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf-8')

describe('device export route registration', () => {
  it('registers the CSV export behind authentication and can_access_devices', () => {
    const line = source.split('\n').find(l => l.includes('improved-devices/export.csv'))
    expect(line).toBeDefined()
    expect(line).toContain('isAuthenticated')
    expect(line).toContain("permitOnGroupIf('can_access_devices')")
  })

  it('exposes the export as a GET, never a mutating verb', () => {
    const line = source.split('\n').find(l => l.includes('improved-devices/export.csv'))
    expect(line.trim().startsWith('app.get(')).toBe(true)
  })
})
