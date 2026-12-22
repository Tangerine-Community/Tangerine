import { passwordMeetsPolicy } from '../../../../../../shared/identity/password-rule';

// The server's check (shared/identity/password-rule.js): a malformed policy is checked as the default
// rule. No policy from the server, or an empty field (left to `required`), means no opinion.
export function passwordPolicyError(password: string, policy: string) {
  if (!policy || !password) return null;
  return passwordMeetsPolicy(password, policy) ? null : { passwordPolicy: true };
}
