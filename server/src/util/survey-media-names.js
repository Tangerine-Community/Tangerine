/**
 * Online-survey media: file type by first bytes (never the client's name) and the stored name
 * `<inputName>_<responseId>.<ext>` (`_p<N>` for part N > 1 of a resumed recording). Pure, no I/O.
 */

/** 'jpeg' | 'webm' | 'mp4' | null, from the leading bytes. WebM is any EBML stream. */
function sniffMediaType (buffer) {
  if (!buffer || buffer.length < 4) return null
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'jpeg'
  if (buffer[0] === 0x1A && buffer[1] === 0x45 && buffer[2] === 0xDF && buffer[3] === 0xA3) return 'webm'
  if (buffer.length >= 8 && buffer.toString('latin1', 4, 8) === 'ftyp') return 'mp4'
  return null
}

// kind -> sniffed type -> extension. A pairing not listed here is refused.
const EXTENSIONS = {
  photo: { jpeg: 'jpg' },
  video: { webm: 'webm', mp4: 'mp4' },
  audio: { webm: 'weba', mp4: 'm4a' }
}

/** The extension for this kind of input and these bytes, or null when they do not belong together. */
function surveyMediaExtension (kind, sniffed) {
  return (EXTENSIONS[kind] && EXTENSIONS[kind][sniffed]) || null
}

/** The stored file name, or null when kind and bytes do not belong together. */
function surveyMediaFileName ({ inputName, kind, responseId, part, sniffed }) {
  const ext = surveyMediaExtension(kind, sniffed)
  if (!ext) return null
  return `${inputName}_${responseId}${part > 1 ? `_p${part}` : ''}.${ext}`
}

module.exports = { sniffMediaType, surveyMediaExtension, surveyMediaFileName }
