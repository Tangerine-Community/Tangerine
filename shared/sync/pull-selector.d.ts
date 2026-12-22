// Hand-written declarations for shared/sync/pull-selector.js (CommonJS), same pattern as
// shared/roster/*.d.ts. `syncDetails` is structurally `SyncCouchdbDetails` on the client; typed
// loosely here so the server (plain JS) and the client agree without importing app classes.
export declare function getAccessClauses (syncDetails: any): Array<any>
export declare function getPullSelector (syncDetails: any, appContextClient: string): any
export declare function docMatchesFlatClause (doc: any, clause: any): boolean
