// Photo, video and audio answers are always saved as media files in client-uploads, never base64 in the
// response, even for groups with no mediaFileStorageLocation key. Reads the player source (Karma cannot).
const fs = require('fs')
const path = require('path')
const { savesToFile } = require('../../client/src/app/sync/media-filename')

test('photo, video and audio always save to a file, whatever the group setting', () => {
  for (const tag of ['TANGY-PHOTO-CAPTURE', 'TANGY-VIDEO-CAPTURE', 'TANGY-AUDIO-RECORDING']) {
    expect(savesToFile(tag, undefined)).toBe(true)
    expect(savesToFile(tag, 'database')).toBe(true)
    expect(savesToFile(tag, 'file')).toBe(true)
  }
})

test('other media follow the group setting', () => {
  expect(savesToFile('TANGY-SIGNATURE', undefined)).toBe(false)
  expect(savesToFile('TANGY-SIGNATURE', 'database')).toBe(false)
  expect(savesToFile('TANGY-SIGNATURE', 'file')).toBe(true)
})

test('the form player decides with savesToFile', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/app/tangy-forms/tangy-forms-player/tangy-forms-player.component.ts'), 'utf8')
  const handler = src.slice(src.indexOf("addEventListener('TANGY_MEDIA_UPDATE'"))
  expect(handler).toMatch(/if \(savesToFile\(input\.tagName, this\.appConfig\.mediaFileStorageLocation\)\)/)
})
