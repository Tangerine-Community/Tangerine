import { _TRANSLATE } from '../../../shared/translation-marker'

/**
 * What to tell somebody whose sign-in did not work: no account on this device vs wrong password.
 * A free function so the wording is testable without the login screen's DI graph.
 * Not an enumeration leak: the account store is the device's own and the names are already listed.
 */
export function loginFailureMessage (usernameExistsOnDevice: boolean): string {
  return usernameExistsOnDevice
    ? _TRANSLATE('That password did not match. Check the password and try again.')
    : _TRANSLATE('There is no account with that username on this device. Check the spelling, or register this device first.')
}

/**
 * The account on this browser was made by another group's app (`UserService.belongsToAnotherGroup`).
 * Every group's app shares the browser's account list, so the name exists here but is not this app's.
 */
export function otherGroupMessage (): string {
  return _TRANSLATE('This account belongs to another Tangerine app on this browser. Sign in from that app, or register a new account here.')
}

/**
 * The user is locked (owner 2026-11-19): the server said so, or the local account was locked by an
 * earlier answer. Names the one way back, since no password opens a locked account offline.
 */
export function lockedMessage (): string {
  return _TRANSLATE('Your account has been locked by an administrator. Once you are unlocked, connect to the internet and tap "Already have an account? Sign in on this device".')
}

/**
 * The message for a sign-in that never got an answer because the local account store threw;
 * not about credentials, so retrying the password cannot help.
 */
export function loginErrorMessage (): string {
  return _TRANSLATE('Sign-in could not be completed on this device. Please restart the app and try again.')
}
