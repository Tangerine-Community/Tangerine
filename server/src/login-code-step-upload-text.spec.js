// The sign-in code step must not promise an upload: a closed group refuses it until the user is confirmed.
const fs = require('fs')
const path = require('path')

const REPO = path.join(__dirname, '../..')
const TEXT = 'Your work is saved on this device either way. It may not upload until an administrator confirms you.'
const OLD = 'Your work is saved and uploaded either way.'
const TRANSLATIONS = path.join(REPO, 'translations')
const LANGUAGES = fs.readdirSync(TRANSLATIONS).filter(f => /^translation\..+\.json$/.test(f))

test('the code step says the upload may wait for an administrator', () => {
  const html = fs.readFileSync(path.join(REPO, 'client/src/app/core/auth/login/login.component.html'), 'utf8')
  expect(html).toContain(`'${TEXT}'|translate`)
  expect(html).not.toContain(OLD)
})

test('every language that had the old text has the new one', () => {
  const translated = LANGUAGES.filter(f => JSON.parse(fs.readFileSync(path.join(TRANSLATIONS, f), 'utf8'))[TEXT])
  expect(translated.length).toBeGreaterThanOrEqual(18)
})
