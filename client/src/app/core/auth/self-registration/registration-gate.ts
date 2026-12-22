// The wizard's rules for the code step and Register, as pure functions tested by
// server/src/routes/registration-no-code-gate.spec.js. A typed code is checked online only.

export type Precheck = 'idle' | 'checking' | 'accepted' | 'invalid' | 'code_required' | 'pending' | 'offline'

/**
 * Whether "I don't have a code" is offered. Before the group settings load, `codeRequired` is the component default.
 * @returns true only when the settings are known, the group needs no code, and no claim or second-device offer is open
 */
export function noCodeOffered(settingsKnown: boolean, codeRequired: boolean, claimMode: boolean, secondDeviceOffer: boolean): boolean {
  return settingsKnown && !codeRequired && !claimMode && !secondDeviceOffer
}

/**
 * Whether "I don't have a code" counts: the switch is on and still offered.
 * @param noCode the switch state
 * @param offered the result of noCodeOffered
 * @returns true only when both hold
 */
export function noCodeOn(noCode: boolean, offered: boolean): boolean {
  return noCode && offered
}

/**
 * What Next does on the code step.
 * @param s.codeTyped the code box holds text
 * @param s.noCode "I don't have a code" was picked
 * @returns 'next' to move on, 'check_again' to check the typed code with the server first, 'blocked' to stay
 */
export function codeStepAction(s: { codeRequired: boolean, claimMode: boolean, precheck: Precheck, codeTyped: boolean, claimError: boolean, noCode: boolean }): 'next' | 'check_again' | 'blocked' {
  if (s.claimMode) { return 'next' }
  if (s.precheck === 'invalid' || s.claimError || s.precheck === 'checking') { return 'blocked' }
  if (s.codeTyped) {
    if (s.precheck === 'accepted') { return 'next' }
    return (s.precheck === 'offline' || s.precheck === 'idle') ? 'check_again' : 'blocked'
  }
  return s.noCode && !s.codeRequired ? 'next' : 'blocked'
}

/**
 * What Register does with the server's live precheck, which overrides what the screen loaded earlier.
 * @returns 'refused' or 'needs_connection' create nothing; 'offline' registers code-less on the device only
 */
export function registerDecision(precheck: Precheck, codeTyped: boolean, codeRequired: boolean): 'refused' | 'needs_connection' | 'online' | 'offline' {
  if (precheck === 'code_required' || precheck === 'invalid') { return 'refused' }
  if (precheck === 'offline') { return (codeTyped || codeRequired) ? 'needs_connection' : 'offline' }
  return 'online'
}
