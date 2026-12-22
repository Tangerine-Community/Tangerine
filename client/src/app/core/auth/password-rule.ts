import { passwordMeetsPolicy } from '../../../../../shared/identity/password-rule'

/**
 * Whether a password satisfies the group's password rule, by the same check the server runs.
 * @param password the password to check
 * @param policy the rule as a regular expression source; empty means any password passes
 * @returns true when it passes; a rule that is not a valid expression is checked as the default rule
 */
export function passwordMeetsRule(password: string, policy: string): boolean {
  return passwordMeetsPolicy(password, policy)
}
