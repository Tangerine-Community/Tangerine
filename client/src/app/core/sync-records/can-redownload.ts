import { SyncLevel } from '../../shared/_classes/app-config.class';

/**
 * Whether the "Re-download all records" button shows on the improved-sync records screen.
 *
 * Shows to everyone in a two-way group, and in an upload-only group to users with "+ own records".
 * Display only: the server refuses a pull to an untrusted device.
 */
export function canRedownload(improved: boolean, syncLevel: string, syncCreatedByMe: boolean | undefined): boolean {
  return improved && (syncLevel === SyncLevel.TwoWay || syncCreatedByMe === true)
}
