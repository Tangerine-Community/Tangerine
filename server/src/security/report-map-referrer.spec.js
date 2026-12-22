/**
 * The report map's OpenStreetMap tile layer must set its own referrer policy (origin only): OSM blocks
 * tiles with no Referer, and the server sends `Referrer-Policy: no-referrer`.
 */
const fs = require('fs')
const path = require('path')

// The content sets tracked in git.
const CONTENT_SETS = ['default']

describe('report map tiles', () => {
  for (const set of CONTENT_SETS) {
    it(`${set}: the OpenStreetMap tile layer sends the page origin as Referer, not the full URL`, () => {
      const core = fs.readFileSync(path.join(__dirname, '..', '..', '..', `content-sets/${set}/client/report-core.js`), 'utf8')
      const call = core.match(/L\.tileLayer\([^)]*\)/)
      expect(call).not.toBeNull()
      expect(call[0]).toMatch(/referrerPolicy:\s*'strict-origin-when-cross-origin'/)
    })
  }
})
