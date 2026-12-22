// Hand-written declarations for shared/identity/username-alias.js (CommonJS), same pattern as
// username-rule.d.ts.
export declare function suggestAlias (
  base: string,
  isTaken: (candidate: string) => Promise<boolean>,
  rng?: () => number
): Promise<string>
