const { isAllowedMediaFilename } = require('../util/media-types.js')

// Files under a group's client-uploads come from tablets and are served from editor-origin mounts, so an
// uploaded .html or .svg would run script as the editor. `sandbox` gives an opaque origin with scripts off.
module.exports = (req, res, next) => {
  let p = req.path
  try { p = decodeURIComponent(p) } catch (e) { /* keep the raw path */ }
  // Case-insensitive: on a case-insensitive groups volume Client-Uploads serves the same files.
  // A group's media folder is editor-origin too: files off the util/media-types.js allow-list get the
  // sandbox; allowed types are left alone (Chrome will not open a sandboxed PDF).
  const inMedia = /\/media\//i.test(p) && !isAllowedMediaFilename(p.split('/').pop())
  if (inMedia || p.toLowerCase().includes('client-uploads')) {
    res.set('Content-Security-Policy', 'sandbox')
  }
  next()
}
