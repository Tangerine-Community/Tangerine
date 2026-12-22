/**
 * What the Release PWA screen says after a release. The server answers HTTP 200 with its own
 * statusCode: 409 means another release of this group is still running, and its text says so.
 * No answer at all means the request never came back.
 */
export function releasePwaErrorMessage(result: any): string {
  if (!result) return 'Release took too long. Please try again.'
  if (result.statusCode === 200) return ''
  if (result.statusCode === 409 && typeof result.data === 'string') return result.data
  return 'Error saving. Please try again.'
}
