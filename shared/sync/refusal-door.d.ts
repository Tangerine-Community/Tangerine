// Hand-written declarations for shared/sync/refusal-door.js (CommonJS), same pattern as
// shared/sync/pull-selector.d.ts. The door set is closed on purpose — see the module header.
export declare type RefusalDoor = 'code' | 'sign-in' | 'locked' | 'wait' | null
export declare function refusalDoorFor (error: string): RefusalDoor
export declare function isRefusalStatus (status: number, error: string): boolean
export declare function isRefusalFresh (refusal: { at?: number } | null, now: number): boolean
export declare const REFUSAL_MAX_AGE_MS: number
export declare const KNOWN_REFUSALS: Array<string>
