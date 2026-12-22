/**
 * The Release PWA screen said "Release took too long" for every failed release, so a group that was
 * busy with another release looked like a timeout. The screen must show what the server answered.
 */
const { releasePwaErrorMessage } = require('../../editor/src/app/groups/release-pwa/release-pwa-message.ts')

test('a busy group shows the server reason, not a timeout', () => {
  const data = 'Another PWA release for this group is already in progress. Please try again in 2 minutes.'
  expect(releasePwaErrorMessage({ statusCode: 409, data })).toBe(data)
})

test('any other failed release shows the generic save error', () => {
  expect(releasePwaErrorMessage({ statusCode: 500, data: { code: 1 } })).toBe('Error saving. Please try again.')
})

test('no answer at all (the request timed out or never reached the server) shows the timeout', () => {
  expect(releasePwaErrorMessage(undefined)).toBe('Release took too long. Please try again.')
})

test('a successful release has no error message', () => {
  expect(releasePwaErrorMessage({ statusCode: 200, data: 'ok' })).toBe('')
})

test('the Release PWA screen shows that message instead of a fixed timeout line', () => {
  const fs = require('fs')
  const path = require('path')
  const dir = path.join(__dirname, '../../editor/src/app/groups/release-pwa')
  const html = fs.readFileSync(path.join(dir, 'release-pwa.component.html'), 'utf8')
  const ts = fs.readFileSync(path.join(dir, 'release-pwa.component.ts'), 'utf8')
  expect(html).not.toMatch(/Release took too long/)
  expect(html).toMatch(/errorMessage\s*\|\s*translate/)
  expect(ts).toMatch(/releasePwaErrorMessage\(/)
})
