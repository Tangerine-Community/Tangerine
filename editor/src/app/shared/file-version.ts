/**
 * A group content file's version (mtimeMs from `X-File-Version`).
 * Send it back as `baseVersion` on save; the server refuses a stale one with 409.
 */
export function fileVersionOf(headers: { get(name: string): string | null }): number | null {
  const raw = headers && headers.get('X-File-Version')
  const version = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
  return Number.isFinite(version) ? version : null
}

/** True when a save was refused because the file changed since it was read. */
export function isStaleSave(e: any): boolean {
  return !!e && e.status === 409 && !!e.error && e.error.status === 'stale'
}
