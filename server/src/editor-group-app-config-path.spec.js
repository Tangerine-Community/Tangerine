/**
 * Group screens must read app-config.json by group id (/editor/<group>/content/app-config.json),
 * never the page-relative ./assets/app-config.json, which 404s or 403s outside /app/<group>/index.html.
 */
const fs = require('fs')
const path = require('path')

const GROUPS_DIR = path.join(__dirname, '../../editor/src/app/groups')

function sources (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p)
    return /\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name) ? [p] : []
  })
}

test('the editor group screens exist where this test looks', () => {
  expect(sources(GROUPS_DIR).length).toBeGreaterThan(50)
})

test('no editor group screen reads app-config.json from the editor bundle', () => {
  const offenders = sources(GROUPS_DIR)
    .filter(f => /['"`]\.?\/?assets\/app-config\.json['"`]/.test(fs.readFileSync(f, 'utf8')))
    .map(f => path.relative(GROUPS_DIR, f))
  expect(offenders).toEqual([])
})
