/**
 * The routes responsesByUserProfileId, responsesByUserProfileShortCode and userProfileByShortCode stay unmounted
 * (they read a teacher's response history by an enumerable short code); the views stay for survey login and sync.
 */
const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
// Line comments only: a /* */ sweep swallows the file on one unbalanced JSDoc.
const lines = source.split(/\r?\n/).map(l => l.replace(/\/\/.*$/, ''))
const exemptions = require('./group-route-exemptions.js')

const MARKERS = ['responsesByUserProfileId/', 'responsesByUserProfileShortCode/', 'userProfileByShortCode/']

describe('the short-code profile routes are not mounted', () => {
  test('admit: the doc write they sat beside is still mounted (the doc read moved to /group-responses/read, run-5 #6)', () => {
    expect(lines.some(l => l.includes("app.put('/api/:groupId/:docId'"))).toBe(true)
  })

  for (const marker of MARKERS) {
    test(`no route serves ${marker}`, () => {
      expect(lines.filter(l => l.includes(marker) && /app\.(get|use|all|post)\(/.test(l))).toEqual([])
    })

    test(`no exemption is left behind for ${marker}`, () => {
      expect(exemptions.filter(e => e.path.includes(marker))).toEqual([])
    })
  }

  test('leaves no claim behind that guessability is the control', () => {
    expect(source).not.toContain('sufficiently hard to guess')
  })
})
