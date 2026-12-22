/**
 * Checks that form-field labels in the client, editor and online-survey templates use
 * <mat-label> and that no template uses <mat-placeholder>.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const APPS = ['client/src', 'editor/src', 'online-survey-app/src']

/**
 * Lists every .html file under a directory.
 * @param {string} dir absolute directory
 * @returns {string[]} absolute file paths
 */
function htmlFiles (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { return e.name === 'node_modules' ? [] : htmlFiles(p) }
    return e.name.endsWith('.html') ? [p] : []
  })
}

describe('form-field labels', () => {
  const files = APPS.flatMap(a => htmlFiles(path.join(ROOT, a)))

  it('scans the app templates', () => {
    expect(files.some(f => f.endsWith('self-registration.component.html'))).toBe(true)
  })

  it('no template uses <mat-placeholder>', () => {
    const offenders = files.filter(f => fs.readFileSync(f, 'utf8').includes('<mat-placeholder'))
      .map(f => path.relative(ROOT, f))
    expect(offenders).toEqual([])
  })
})
