export declare function resolvePullScope (args: {
  userProfileId: string,
  getTrustDoc: () => Promise<any>,
  getProfile: () => Promise<any>,
  // Optional. Supplying it makes the legacy profile scope a ONE-TIME migration into the server-only
  // store instead of a per-request read of a document the device can push. A read-only caller may omit
  // it; the enforcing caller must not.
  putTrustDoc?: (doc: any) => Promise<any>
}): Promise<any>
export declare function emptyPullScope (userProfileId: string): any
export declare function sanitizeScope (scope: any): any[]
