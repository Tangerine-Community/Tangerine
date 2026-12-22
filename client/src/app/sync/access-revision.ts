/**
 * Decides whether the tablet is rebuilt when the server's per-teacher `accessRevision` counter moves
 * (she lost a record). The existing re-onboard removes it; archive is not a loss.
 */
export type AccessRevisionStep = 'none' | 'record' | 'rebuild'

export function accessRevisionStep(
  previous: any, current: any, opts: { isFirstSync: boolean, rebuiltThisSync: boolean }
): AccessRevisionStep {
  // No counter from the server: the legacy device path, or a store it could not read. Keep what we have.
  if (current === null || current === undefined) { return 'none' }
  if (previous === current) { return 'none' }
  // First sight of a counter (an upgraded tablet), a first sync, or a scope change that already rebuilt
  // this sync: the database is as fresh as a rebuild would make it, so only remember the value.
  if (previous === null || previous === undefined || opts.isFirstSync || opts.rebuiltThisSync) { return 'record' }
  return 'rebuild'
}
