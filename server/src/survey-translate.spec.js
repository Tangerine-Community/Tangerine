// The online survey's strings follow the language picker: _TRANSLATE looks up window.translation on each call,
// and templates read strings through getters so a switch shows on the next render.
const fs = require('fs')
const path = require('path')
const { _TRANSLATE } = require('../../online-survey-app/src/app/shared/_services/translation-marker')

const app = path.join(__dirname, '../../online-survey-app/src/app')
const read = (file) => fs.readFileSync(path.join(app, file), 'utf8')

afterEach(() => { delete globalThis.window })

test('_TRANSLATE returns the loaded translation, and the English string when there is none', () => {
  expect(_TRANSLATE('Retry upload')).toBe('Retry upload')
  globalThis.window = { translation: { 'Retry upload': 'Réessayer l\'envoi' } }
  expect(_TRANSLATE('Retry upload')).toBe('Réessayer l\'envoi')
  expect(_TRANSLATE('Uploading...')).toBe('Uploading...')
})

test('Retry upload is read when rendered, so it follows a language switch', () => {
  const ts = read('tangy-forms/tangy-forms-player/tangy-forms-player.component.ts')
  expect(ts).toMatch(/get retryLabel\(\)\s*\{\s*return _TRANSLATE\('Retry upload'\)/)
})

test('the submitted page shows its message through _TRANSLATE', () => {
  const html = read('form-submitted-success/form-submitted-success.component.html')
  const ts = read('form-submitted-success/form-submitted-success.component.ts')
  expect(html).not.toMatch(/\{\{\s*'Thank you/)
  expect(ts).toMatch(/_TRANSLATE\('Thank you\. Your form response has been submitted\.'\)/)
})
