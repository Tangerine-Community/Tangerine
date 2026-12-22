/**
 * The tablet's "import my profile by short code" page makes no request and deletes nothing (its routes are removed).
 * A server Jest spec over the component files, since Karma cannot read source text.
 */
const fs = require('fs')
const path = require('path')

const DIR = path.join(__dirname, '..', '..', '..', 'client', 'src', 'app', 'user-profile', 'import-user-profile')
const ts = fs.readFileSync(path.join(DIR, 'import-user-profile.component.ts'), 'utf8')
const html = fs.readFileSync(path.join(DIR, 'import-user-profile.component.html'), 'utf8')
const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'translations', 'translation.en.json'), 'utf8'))

const MESSAGE = 'Profile import is no longer available on this sync setting. Install the latest app and ask your administrator to turn on Upload + own records sync.'

describe('import-user-profile page', () => {
  test('admit: shows the replacement message, translated', () => {
    expect(html).toContain(`{{'${MESSAGE}'|translate}}`)
    expect(en[MESSAGE]).toBe(MESSAGE)
  })

  test('makes no HTTP request', () => {
    expect(ts).not.toMatch(/HttpClient|this\.http\b|serverUrl|uploadToken/)
  })

  test('deletes nothing', () => {
    expect(ts).not.toMatch(/\.remove\(|\.put\(|saveUserAccount/)
  })

  test('calls none of the removed routes', () => {
    expect(ts + html).not.toMatch(/userProfileByShortCode|responsesByUserProfileShortCode/)
  })
})
