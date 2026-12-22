/**
 * The one list of file types a group's media may hold. Media is served from the editor origin, so
 * types a browser runs as a document (.html, .svg, .js) must stay off it. Change it here only.
 */
const MEDIA_EXTENSIONS = new Set([
  // images
  'jpg', 'jpeg', 'png', 'gif', 'webp',
  // documents
  'pdf', 'doc', 'docx', 'txt', 'xls', 'xlsx',
  // audio (incl. what Android and browsers record: m4a/aac/amr/3gp/ogg/opus/weba)
  'mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'amr', 'weba',
  // video
  'mp4', 'm4v', 'mov', 'webm', '3gp',
  // fonts
  'woff', 'woff2', 'ttf', 'otf'
])

/** The list as an `<input accept>` / `<vaadin-upload accept>` value: `.jpg,.jpeg,...`. */
const MEDIA_ACCEPT = [...MEDIA_EXTENSIONS].map(extension => '.' + extension).join(',')

function mediaExtension (filename) {
  const name = typeof filename === 'string' ? filename : ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

function isAllowedMediaFilename (filename) {
  return MEDIA_EXTENSIONS.has(mediaExtension(filename))
}

module.exports = { MEDIA_EXTENSIONS, MEDIA_ACCEPT, isAllowedMediaFilename }
