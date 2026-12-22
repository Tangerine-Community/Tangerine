/**
 * Finding 125: a group's media folder is served from the editor origin, so an uploaded .html or .svg
 * opened from a link ran script with the viewer's editor session. Owner 2026-11-25: media uploads take
 * an allow-list of common document, image, audio and video types and refuse the rest.
 */
const { isAllowedMediaFilename } = require('./media-types.js')

describe('isAllowedMediaFilename', () => {
  test.each([
    'photo.jpg', 'photo.JPEG', 'icon.png', 'anim.gif', 'pic.webp', 'guide.pdf', 'letter.doc', 'letter.docx',
    'notes.txt', 'sheet.xls', 'sheet.xlsx', 'song.mp3', 'voice.m4a', 'voice.aac', 'voice.wav', 'voice.ogg', 'voice.oga', 'voice.opus',
    'voice.amr', 'voice.weba', 'clip.mp4', 'clip.m4v', 'clip.mov', 'clip.webm', 'clip.3gp',
    // fonts (owner 2026-11-30)
    'Andika.woff2', 'Andika.woff', 'Andika.ttf', 'Andika.OTF'
  ])('ADMIT: %s', (name) => {
    expect(isAllowedMediaFilename(name)).toBe(true)
  })

  test.each([
    'page.html', 'page.htm', 'icon.svg', 'app.js', 'page.xhtml', 'x.jpg.html', 'noextension', '', '.jpg', 'x.jpg.'
  ])('refuses %s', (name) => {
    expect(isAllowedMediaFilename(name)).toBe(false)
  })
})

// Owner 2026-11-26: ONE list. It lives in shared/media/media-types.js; this util re-exports it, and
// the editor media library builds its upload `accept` from it rather than keeping a copy.
describe('one media list', () => {
  const fs = require('fs')
  const path = require('path')
  const shared = require('../../../shared/media/media-types.js')

  test('the server util is the shared module, not a copy', () => {
    expect(require('./media-types.js')).toBe(shared)
  })

  test('the editor accept attribute is built from the list', () => {
    expect(shared.MEDIA_ACCEPT).toBe([...shared.MEDIA_EXTENSIONS].map(e => '.' + e).join(','))
  })

  test('the editor media library template binds the shared accept and holds no list of its own', () => {
    const dir = path.join(__dirname, '..', '..', '..', 'editor', 'src', 'app', 'groups', 'group-media')
    const html = fs.readFileSync(path.join(dir, 'group-media.component.html'), 'utf8')
    const ts = fs.readFileSync(path.join(dir, 'group-media.component.ts'), 'utf8')
    expect(html).toContain('[accept]="mediaAccept"')
    expect(html).not.toMatch(/accept="\.\w/)
    expect(ts).toMatch(/shared\/media\/media-types/)
  })
})
