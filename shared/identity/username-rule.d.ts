// Hand-written declarations for shared/identity/username-rule.js (CommonJS), same pattern as
// shared/sync/refusal-door.d.ts. Creation only - see the module header.
export declare type UsernameVerdict =
  | { ok: true, username: string }
  | { ok: false, reason: 'username_required' | 'username_invalid', problem: string, offender?: string }
export declare function sanitizeNewUsername (username: any): string
export declare function validateNewUsername (username: any): UsernameVerdict
// The refusal as one line: what is wrong, then the rule. `translate` takes one whole sentence -
// every piece is a translation key, so nothing is assembled before it is looked up.
export declare function usernameProblemMessage (verdict: UsernameVerdict, translate?: (text: string) => string): string
export declare const USERNAME_PATTERN: RegExp
export declare const USERNAME_RECIPE: string
export declare const USERNAME_PROBLEM: {
  required: string, character: string, tooShort: string, tooLong: string, start: string
}
