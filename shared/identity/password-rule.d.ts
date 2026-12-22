// Hand-written declarations for shared/identity/password-rule.js (CommonJS), same pattern as username-rule.d.ts.
export declare type PasswordSettings = { minLength: number, upperAndLower: boolean, number: boolean, special: boolean }
export declare const DEFAULT_POLICY: string
export declare const DEFAULT_SETTINGS: PasswordSettings
export declare const MIN_LENGTH_FLOOR: number
export declare function policyCompiles (policy: string): boolean
export declare function usablePolicy (policy: string): string
export declare function passwordMeetsPolicy (password: string, policy: string): boolean
export declare function policyFromSettings (settings: PasswordSettings): string
export declare function settingsFromPolicy (policy: string): PasswordSettings | null
export declare function recipeFromSettings (settings: PasswordSettings): string
