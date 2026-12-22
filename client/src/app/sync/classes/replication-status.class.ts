import {AppInfo} from "../../device/services/device.service";

export class ReplicationStatus {
  cancelled = false
  pulled:number
  pushed:number
  forcePushed:number
  pullConflicts:Array<string>
  pushConflicts:Array<string>
  info: any
  error:any
  remaining:any
  direction:any
  pullError: any
  // Set when a run completed past records that failed to save locally (see skipFailedPullDocs).
  pullFailedIds?: string[]
  pullFailedLastSeq?: any
  pushError: any
  // HTTP status of the request that ended the sync early, when there was one.
  httpStatus?: number
  // True when a push stopped before it reached every record.
  aborted?: boolean
  initialPushLastSeq: any;  // used for the 'since' property when initiating a replication
  initialPullLastSeq: any;
  currentPushLastSeq: any;  // status.info.last_seq after sync is concluded.
  currentPullLastSeq: any;
  tangerineVersion: any;
  message: string;
  effectiveConnectionType: string;
  networkDownlinkSpeed: string;
  networkDownlinkMax: string;
  deviceInfo: AppInfo
  dbDocCount: any;
  batchSize: any;
  localDocsForLocation: any;
  syncCouchdbServiceStartTime: string;
  syncCouchdbServiceEndime: string;
  syncCouchdbServiceDuration: number;
  userAgent: string;
  localDocsCount: number;
  remoteDocsCount: number;
  idsToSyncCount: number;
  compareDocsStartTime: string;
  compareDocsEndTime: string;
  compareSyncDuration: number;
  fullSync: string;
  compareDocsDirection: string;
  deletedArchivedDocs: number;
  storageAvailable: number;
  hadPushSuccess: boolean;
  hadPullSuccess: boolean;
  // Improved SP1 (feat/sp1-two-way-sync): set when the server refuses sync because the device is
  // locked (423). `deviceLockMessage` carries the admin's lock-screen message when present.
  deviceLocked: boolean;
  deviceLockMessage: string;
  // Improved SP1 (D56, Phase S2): number of local docs removed by the purge-on-scope-change pass
  // (out-of-pull-scope docs tombstoned locally after a clean push; never replicated to the server).
  purged?: number;
}
