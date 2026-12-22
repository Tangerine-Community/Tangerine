/**
 * The roster editor screen reads its group id with the shared `groupIdFromUrl`
 * (`server/src/util/module-ui-helpers.js`). The UI bundle has no runner, so this checks source and bundle.
 */
const fs = require('fs')
const path = require('path')

const API = path.join(__dirname, 'ui-src', 'editor', 'lib', 'api.js')
const BUNDLES = [path.join(__dirname, 'ui', 'custom-scripts.js'), path.join(__dirname, 'ui-src', 'editor', 'custom-scripts.js')]

describe('roster UI group id', () => {
  const src = fs.readFileSync(API, 'utf8')

  it('comes from the shared helper', () => {
    expect(src).toMatch(/import \{ groupIdFromUrl \} from '(\.\.\/){5}util\/module-ui-helpers\.js'/)
    expect(src).toMatch(/groupIdFromUrl\(window\.location\.href\)/)
  })

  it('has no match of its own', () => {
    expect(src).not.toMatch(/group-\[0-9a-f-\]\+/)
  })

  // The helper answers undefined for "no group"; the screen prints this value, so it must stay a string.
  it('still answers a string when the URL has no group', () => {
    expect(src).toMatch(/groupIdFromUrl\(window\.location\.href\) \|\| ''/)
  })

  it.each(BUNDLES)('is in the built bundle %s', (bundle) => {
    const built = fs.readFileSync(bundle, 'utf8')
    expect(built).toContain(String.raw`(?:editor-modules|groups)\/(group-[^/#?]+)`)
    expect(built).not.toMatch(/group-\[0-9a-f-\]\+/)
  })
})
