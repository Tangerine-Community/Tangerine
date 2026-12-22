/**
 * Checks the one shared canonicalJson (shared/util/canonical-json.js) and that no other copy is defined.
 */
const fs = require('fs')
const path = require('path')
const { canonicalJson } = require('../../shared/util/canonical-json.js')

const ROOT = path.join(__dirname, '..', '..')

/**
 * Lists source files under a folder, skipping dependencies and build output.
 * @param {string} dir folder to walk
 * @returns {string[]} .js and .ts file paths
 */
function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (['node_modules', 'dist', '.angular', 'builds'].includes(e.name)) return []
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return sources(p)
    return /\.(js|ts)$/.test(e.name) && !/\.(spec|d)\./.test(e.name) ? [p] : []
  })
}

describe('shared canonicalJson', () => {
  it('sorts keys at every level, whatever the input order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 0 }], c: null } }))
      .toBe('{"a":{"c":null,"d":[2,{"x":0,"y":1}]},"b":1}')
  })

  it('skips undefined fields', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}')
  })

  it('serialises plain values as JSON does', () => {
    expect(canonicalJson('q"')).toBe('"q\\""')
    expect(canonicalJson(1.5)).toBe('1.5')
    expect(canonicalJson(null)).toBe('null')
  })

  it('is the only canonicalJson defined in client, server and shared sources', () => {
    const defining = ['client/src', 'server/src', 'shared']
      .flatMap(d => sources(path.join(ROOT, d)))
      .filter(f => /function canonicalJson\b/.test(fs.readFileSync(f, 'utf8')))
      .map(f => path.relative(ROOT, f).split(path.sep).join('/'))
    expect(defining).toEqual(['shared/util/canonical-json.js'])
  })
})
