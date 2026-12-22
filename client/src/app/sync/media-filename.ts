/**
 * Upload file names for recordings: `<input name>_<responseId>`, and `_p<n>` for each part a
 * resumed background recording adds (part 1 keeps the plain name).
 */
export function mediaBaseName(name: string, responseId: string, part?: number): string {
  return `${name}_${responseId}${part > 1 ? `_p${part}` : ''}`
}

// Photo, video and audio always go to a media file, never base64 in the response. Other media
// (a signature) follow the group's mediaFileStorageLocation, which older groups do not have.
const ALWAYS_FILE = ['TANGY-PHOTO-CAPTURE', 'TANGY-VIDEO-CAPTURE', 'TANGY-AUDIO-RECORDING']
export function savesToFile(tagName: string, mediaFileStorageLocation?: string): boolean {
  return ALWAYS_FILE.includes(tagName) || mediaFileStorageLocation === 'file'
}

export function recordingExtension(tagName: string): string {
  return tagName === 'TANGY-VIDEO-CAPTURE' ? '.webm' : '.weba'
}
