import { loginFailureMessage, loginErrorMessage, otherGroupMessage, lockedMessage } from './login-failure';
import { VariableService } from './../../../shared/_services/variable.service';
import { UpdateService, VAR_UPDATE_IS_RUNNING } from './../../../shared/_services/update.service';
import { DeviceService } from './../../../device/services/device.service';

import {from as observableFrom,  Observable } from 'rxjs';


import { Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AppConfigService } from '../../../shared/_services/app-config.service';

import { UserService } from '../../../shared/_services/user.service';
import { ImprovedCredentialService } from '../../../sync/improved-credential.service';
import { _TRANSLATE } from '../../../shared/translation-marker';
import { suggestAlias } from '../../../../../../shared/identity/username-alias';
import { passwordMeetsRule } from '../password-rule';

@Component({
  standalone: false,
  selector: 'app-login',
  templateUrl: './login.component.html',
  styleUrls: ['./login.component.css']
})
export class LoginComponent implements OnInit, OnDestroy {
  errorMessage = '';
  adminPassword = ''
  returnUrl: string; // stores the value of the url to redirect to after login
  user = { username: '', password: '', newPassword: '' };
  users = [];
  installed = false
  showRecoveryInput = false;
  securityQuestionText;
  allUsernames;
  listUsernamesOnLoginScreen;
  requiresAdminPassword = false
  noPassword = false
  hidePassword = true
  // Improved SP1 (S3c, D68): routes the REGISTER tab to the new self-registration wizard.
  improvedMode = false
  passwordPolicy: string
  passwordRecipe: string
  // Improved SP1 (Part C) — username-collision resolution panel state (replaces the old
  // confirm()/alert()). Shown after login when the server reports this username is owned by a
  // different profile. `collisionUsername`/`collisionPassword` hold the just-typed credentials.
  collisionMode = false
  // Finding 121 (b): the server spent a personal code on this profile, so only the rename exit is offered.
  collisionClaimed = false
  collisionBusy = false
  collisionUsername = ''
  private collisionPassword = ''
  suggestedName = ''
  /*
   * Registration-code step, shown only after a correct password, for a device with no credential.
   * Always skippable: a missing code must never stop someone logging in; it only buys downloads.
   */
  codeStepMode = false
  // Her current password fails the group's rule: she is signed out until she chooses one that passes.
  weakPasswordMode = false
  weakNewPassword = ''
  weakConfirmPassword = ''
  weakPasswordRecipe = ''
  private weakPasswordPolicy = ''
  codeStepBusy = false
  codeStepUsername = ''
  codeStepValue = ''
  codeStepMessage = ''
  /** Seconds remaining on the per-user code-attempt lockout; 0 when not locked. */
  codeStepLockedFor = 0
  /** Where to land once the code step is finished or skipped - the route login had chosen. */
  private codeStepThen = '/'
  // Refresh the username dropdown when the window regains focus, so a rename / new registration
  // performed elsewhere (or in another flow) shows up without an app reload.
  private onFocus = () => { this.refreshUsernames() }
  @ViewChild('customLoginMarkup', {static: true}) customLoginMarkup: ElementRef;
  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private userService:UserService,
    private usersService: UserService,
    private variableService:VariableService,
    private appConfigService: AppConfigService,
    private improvedCredentialService: ImprovedCredentialService
  ) { }

  async ngOnInit() {
    this.installed = await this.variableService.get('installed') ? true : false
    const appConfig = await this.appConfigService.getAppConfig();
    const homeUrl = appConfig.homeUrl;
    this.noPassword = appConfig.noPassword
    this.improvedMode = appConfig.syncCompatibilityMode === 'improved'
    this.requiresAdminPassword = appConfig.syncProtocol === '2' ? true : false
    this.securityQuestionText = appConfig.securityQuestionText;
    this.listUsernamesOnLoginScreen = appConfig.listUsernamesOnLoginScreen;
    this.passwordPolicy = appConfig.passwordPolicy;
    this.passwordRecipe = appConfig.passwordRecipe;
    await this.refreshUsernames();
    window.addEventListener('focus', this.onFocus);
    this.returnUrl = this.route.snapshot.queryParams['returnUrl'] || homeUrl;
    if (this.userService.isLoggedIn()) {
      this.router.navigate([this.returnUrl]);
    }
    this.customLoginMarkup.nativeElement.innerHTML = appConfig.customLoginMarkup || '';

  }

  ngOnDestroy() {
    window.removeEventListener('focus', this.onFocus);
  }

  /** (Re)load the username dropdown from local accounts (their current `username` aliases). */
  async refreshUsernames() {
    if (this.listUsernamesOnLoginScreen) {
      this.allUsernames = await this.usersService.getUsernames();
    }
  }

  async toggleRecoveryInput() {
    this.showRecoveryInput = !this.showRecoveryInput;
  }

  async resetPassword() {
    this.errorMessage = ''
    if (await this.appConfigService.syncProtocol2Enabled() && !await this.userService.confirmPassword('admin', this.adminPassword)) {
      this.errorMessage = _TRANSLATE('Admin password incorrect.')
      return
    }
    const policy = new RegExp(this.passwordPolicy)
    if (!policy.test(this.user.newPassword)) {
      this.errorMessage = _TRANSLATE('Password is not strong enough.') + ' ' + _TRANSLATE(this.passwordRecipe)
      return
    }
    this.user.password = this.user.newPassword
    observableFrom(this.userService.resetPassword(this.user, this.adminPassword)).subscribe(data => {
      if (data) {
        this.router.navigate([this.returnUrl]);
      } else {
        this.errorMessage = _TRANSLATE('Password Reset Unsuccesful');
      }
    }, error => {
      this.errorMessage = _TRANSLATE('Password Reset Unsuccesful');

    });
  }

  /**
   * Whether the password she signed in with must be replaced: the server refused her account for it,
   * or the rule in force (offline: the group's) does not accept it. Loads the rule for the form.
   * @param provisionStatus the `ensureCentralAccount` status from this login
   * @param password the password she signed in with
   */
  private async mustReplaceWeakPassword(provisionStatus: string, password: string): Promise<boolean> {
    const rule = await this.improvedCredentialService.getPasswordRule().catch(() => ({ policy: '', recipe: '' }));
    this.weakPasswordPolicy = rule.policy;
    this.weakPasswordRecipe = rule.recipe;
    if (provisionStatus === 'weak') { return true; }
    return !passwordMeetsRule(password, rule.policy);
  }

  /** Save the new password locally, sign in with it, and create the server account with it. */
  async submitWeakPasswordChange() {
    this.errorMessage = '';
    const username = this.user.username;
    const newPassword = this.weakNewPassword;
    if (!newPassword || newPassword !== this.weakConfirmPassword) {
      this.errorMessage = _TRANSLATE('Passwords do not match.');
      return;
    }
    if (newPassword === this.user.password) {
      this.errorMessage = _TRANSLATE('Choose a password different from the current one.');
      return;
    }
    if (!passwordMeetsRule(newPassword, this.weakPasswordPolicy)) {
      this.errorMessage = _TRANSLATE('Password is not strong enough.') + ' ' + _TRANSLATE(this.weakPasswordRecipe);
      return;
    }
    const serverPassword = (await this.improvedCredentialService.pendingServerPassword(username, this.user.password)
      .catch(() => null)) || this.user.password;
    await this.userService.changeUserPassword({ username, newPassword }, undefined);
    if (!await this.userService.login(username, newPassword)) {
      this.errorMessage = _TRANSLATE('Password Reset Unsuccesful');
      return;
    }
    const rotated = await this.improvedCredentialService.rotateServerPassword(username, serverPassword, newPassword)
      .catch(() => 'kept');
    if (rotated === 'reset') {
      await this.improvedCredentialService.ensureCentralAccount(username, newPassword)
        .catch(e => { console.log('ensureCentralAccount after password change: ' + e); return { status: 'error' as const }; });
    }
    this.user.password = newPassword;
    this.weakPasswordMode = false;
    if (await this.improvedCredentialService.isForcedPasswordChange(username)) {
      this.router.navigate(['/account-signin'], { queryParams: { username, forced: '1' } });
      return;
    }
    this.router.navigate(['' + this.returnUrl]);
  }

  // we need to have error msg for admin pass failure
  loginUser() {
    observableFrom(this.userService.login(this.user.username, this.user.password)).subscribe(async data => {
      if (data) {
        // D71 (silent, always-on central login): we hold the plaintext password only at this moment,
        // so ensure the server has a hashed {group}-accounts record for this user (rights-free,
        // idempotent, improved-mode only). Best-effort — never blocks landing after login.
        let provisionStatus = '';
        if (this.improvedMode) {
          await this.improvedCredentialService.syncServerPassword(this.user.username, this.user.password)
            .catch(e => { console.log('syncServerPassword after login: ' + e); return 'none'; });
          const provision = await this.improvedCredentialService
            .ensureCentralAccount(this.user.username, this.user.password)
            .catch(e => { console.log('ensureCentralAccount after login: ' + e); return { status: 'error' as const }; });
          provisionStatus = provision.status;
          // Username COLLISION (two devices registered the same name offline): resolve it now with a
          // simple prompt — sign in to MERGE, or rename this device's account. Both navigate.
          if (provision.status === 'collision') {
            await this.handleUsernameCollision(this.user.username, this.user.password, provision['claimed'] === true);
            return;
          }
          // Adopt: the profile's central account has a different username; take that name here.
          if (provision.status === 'adopt' && provision.username) {
            this.user.username = await this.improvedCredentialService
              .adoptCentralUsername(this.user.username, provision.username);
            await this.refreshUsernames();
          }
        }
        // A LOCKED user may not sign in on the tablet (owner 2026-11-19). The local password matched,
        // so undo that, scramble the local password (offline sign-in fails from now on), and say why.
        // Unlock is "Already have an account? Sign in on this device", which the server must admit.
        if (this.improvedMode && await this.improvedCredentialService.isUserLocked(this.user.username).catch(() => false)) {
          await this.userService.lockLocalAccount(this.user.username).catch(() => {});
          await this.userService.logout().catch(() => {});
          this.errorMessage = lockedMessage();
          return;
        }
        if (this.improvedMode && await this.mustReplaceWeakPassword(provisionStatus, this.user.password)) {
          await this.userService.logout().catch(() => {});
          this.weakNewPassword = '';
          this.weakConfirmPassword = '';
          this.weakPasswordMode = true;
          return;
        }
        // D67a enforcement — if an admin reset this user's central password (flag persisted locally
        // from an earlier online status check), the local login must NOT land normally; route to
        // /account-signin so the user sets a new password. Applies even offline (marker is local).
        if (this.improvedMode && await this.improvedCredentialService.isForcedPasswordChange(this.user.username)) {
          this.router.navigate(['/account-signin'], { queryParams: { username: this.user.username, forced: '1' } });
        } else if (await this.variableService.get(VAR_UPDATE_IS_RUNNING)) {
          this.router.navigate(['/update']);
        } else if (await this.shouldAskForCode(this.user.username)) {
          // FINDING 53 - the server has refused this device a credential and named a code as the way
          // in. Ask once, here, with the landing route remembered so skipping costs nothing.
          this.codeStepThen = '' + this.returnUrl;
          this.codeStepUsername = this.user.username;
          this.codeStepValue = '';
          this.codeStepMessage = '';
          this.codeStepMode = true;
        } else {
          this.router.navigate(['' + this.returnUrl]);
        }
      } else {
        // `userService.login` returns a bare false for both unknown username and wrong password; read locally to tell them apart.
        if (await this.userService.belongsToAnotherGroup(this.user.username).catch(() => false)) {
          this.errorMessage = otherGroupMessage();
          return;
        }
        // Locked earlier (owner 2026-11-19): no password opens it, so "did not match" would mislead.
        if (await this.userService.isLockedLocally(this.user.username).catch(() => false)) {
          this.errorMessage = lockedMessage();
          return;
        }
        const known = await this.userService.doesUserExist(this.user.username).catch(() => true);
        this.errorMessage = loginFailureMessage(known);
      }
    }, error => {
      // NOT a credentials message: the local account store threw, so nothing was authenticated
      // either way and retrying the password cannot help.
      console.error(error);
      this.errorMessage = loginErrorMessage();
    });
  }

  /** Username collision at login: a central account with this name exists under a different profile; user picks merge or rename to a free alias. */
  async handleUsernameCollision(username: string, password: string, claimed = false) {
    // Show the in-screen panel with a free suggested alias ready.
    this.collisionUsername = username;
    this.collisionPassword = password;
    this.collisionClaimed = claimed;
    this.errorMessage = '';
    this.suggestedName = await this.suggestAvailableUsername(username);
    this.collisionMode = true;
  }

  /** Collision panel — "yes, this was me": sign in to the existing central account (merge). */
  collisionSignIn() {
    // Finding 121 (b): a personal code proved who she is; merging into someone else's account is not an exit.
    if (this.collisionClaimed) { return }
    const username = this.collisionUsername;
    this.collisionMode = false;
    this.router.navigate(['/account-signin'], { queryParams: { username } });
  }

  /** Collision panel — "different person": rename this device's account to the chosen free alias
   *  (a one-field edit thanks to username-as-alias), re-provision the central account under it, and
   *  land on the home screen. renameUsername re-emits the login event so the shell greeting updates. */
  async collisionRename() {
    const newAlias = (this.suggestedName || '').trim();
    if (!newAlias || this.collisionBusy) { return }
    this.collisionBusy = true;
    this.errorMessage = '';
    try {
      // Guard against the user editing the suggestion into a name that is itself taken.
      if (await this.userService.isUsernameTaken(newAlias)) {
        this.errorMessage = _TRANSLATE('That username is already used on this device.');
        this.collisionBusy = false;
        return;
      }
      // ...and on the server: the field is editable, so she may have typed a name another tablet holds.
      const check = await this.improvedCredentialService.usernameAvailable(newAlias);
      if (check && check.available === false) {
        await this.offerAnotherAlias(this.collisionUsername);
        return;
      }
      const root = await this.improvedCredentialService.aliasRoot(this.collisionUsername);
      await this.improvedCredentialService.renameToAlias(this.collisionUsername, newAlias, root);
      const provision = await this.improvedCredentialService.ensureCentralAccount(newAlias, this.collisionPassword)
        .catch(e => { console.log('ensureCentralAccount after rename: ' + e); return { status: 'error' as const }; });
      await this.refreshUsernames();
      // Another tablet took this alias between probe and write; stay under the carried alias and offer another.
      if (provision.status === 'collision') {
        this.collisionUsername = newAlias;
        await this.offerAnotherAlias(newAlias);
        return;
      }
      this.collisionMode = false;
      this.collisionPassword = '';
      this.router.navigate(['' + this.returnUrl]);
    } catch (e) {
      console.log('collisionRename failed: ' + e);
      this.errorMessage = _TRANSLATE('Could not rename your account. Please try again.');
      this.collisionBusy = false;
    }
  }

  /** The alias she chose is taken after all: say so, offer a fresh one, and release the panel. */
  private async offerAnotherAlias(current: string) {
    this.errorMessage = _TRANSLATE('That username was just taken. Here is another one.');
    this.suggestedName = await this.suggestAvailableUsername(current);
    this.collisionBusy = false;
  }

  /**
   * Free alias for a taken name: a random `root_NN` (see shared/identity/username-alias.js), free on
   * this device and on the server. The root is the name she first typed, so a device already renamed
   * to `zzc121_47` is offered `zzc121_23`, never `zzc121_47_23`.
   */
  async suggestAvailableUsername(base: string): Promise<string> {
    const root = await this.improvedCredentialService.aliasRoot((base || '').trim());
    return suggestAlias(root, async candidate => {
      if (await this.userService.isUsernameTaken(candidate)) { return true }
      const check = await this.improvedCredentialService.usernameAvailable(candidate);
      return !!check && check.available === false;
    });
  }

  register(): void {
    this.router.navigate(['/register']);
  }



  // --- FINDING 53: the registration-code step -------------------------------

  /**
   * Whether to ask this user for a code after login. Only when the server has actually refused this
   * device a credential AND named a code as the door: 'sign-in' is handled by the existing
   * account-signin link, and 'locked' has no door to offer, so neither reaches here.
   */
  async shouldAskForCode(username: string): Promise<boolean> {
    if (!this.improvedMode || !username) { return false }
    try {
      // Ask the server again before prompting: the stored refusal may be stale if an admin confirmed the device since.
      await this.improvedCredentialService.ensureCredential(username)
      const door = await this.improvedCredentialService.refusalDoor(username)
      // 'wait' means the per-user code cap was hit; still show the step so the user sees why and for how long.
      if (door === 'wait') {
        const refusal = await this.improvedCredentialService.getRefusal(username)
        this.codeStepLockedFor = (refusal && refusal.retryAfterSeconds) || 0
        return true
      }
      this.codeStepLockedFor = 0
      return door === 'code'
    } catch (e) { return false }
  }

  /** FINDING 54 - true while the per-user cap is in force; the code box is hidden. */
  get codeStepLocked(): boolean { return this.codeStepLockedFor > 0 }

  /** The wait, rounded up to whole minutes — a countdown in seconds invites watching the clock. */
  get codeStepLockMinutes(): number { return Math.max(1, Math.ceil(this.codeStepLockedFor / 60)) }

  /**
   * Consume the code (the same calls the registration wizard makes). A PERSONAL code lands trusted,
   * which is what restores downloading; a group entry code admits but stays upload-only until an
   * admin confirms, so the message distinguishes the two rather than claiming success for both.
   */
  async submitLoginCode() {
    const code = (this.codeStepValue || '').trim()
    if (!code || this.codeStepBusy) { return }
    this.codeStepBusy = true
    this.codeStepMessage = ''
    try {
      const verdict = await this.registerWithTypedCode(code)
      if (verdict === 'trusted' || verdict === 'unconfirmed') {
        await this.improvedCredentialService.clearRefusal(this.codeStepUsername)
        this.codeStepBusy = false
        this.finishCodeStep()
        return
      }
      if (verdict === 'offline') {
        this.codeStepMessage = _TRANSLATE('No connection. You can continue and enter this later.')
      } else {
        // FINDING 54 - the server counts failed attempts per user and returns how many are left. Warn
        // BEFORE the door shuts, so being locked out is never a surprise.
        const refusal = await this.improvedCredentialService.getRefusal(this.codeStepUsername)
        const left = refusal && typeof refusal.attemptsRemaining === 'number' ? refusal.attemptsRemaining : null
        if (refusal && refusal.retryAfterSeconds) {
          this.codeStepLockedFor = refusal.retryAfterSeconds
          this.codeStepMessage = _TRANSLATE('Too many incorrect codes. Please wait a few minutes before trying again, or continue without a code.')
        } else if (left === 0) {
          this.codeStepMessage = _TRANSLATE('That code was not accepted. This was your last attempt for now — please check it with your supervisor.')
        } else if (left !== null) {
          this.codeStepMessage = _TRANSLATE('That code was not accepted.') + ' ' +
            left + ' ' + _TRANSLATE('attempt(s) left before you have to wait.')
        } else {
          this.codeStepMessage = _TRANSLATE('That code was not accepted. Check it with your supervisor, or continue without it.')
        }
      }
    } catch (e) {
      this.codeStepMessage = _TRANSLATE('That code could not be checked. You can continue without it.')
    }
    this.codeStepBusy = false
  }

  /** Registers this device with the typed code: the group's entry code when the server knows it as one, else a personal code. */
  private async registerWithTypedCode(code: string): Promise<'trusted' | 'unconfirmed' | 'rejected' | 'offline'> {
    const check = await this.improvedCredentialService.precheckEntryCode(code)
    if (check === 'offline') { return 'offline' }
    return check === 'accepted'
      ? this.improvedCredentialService.registerWithEntryCode(this.codeStepUsername, code)
      : this.improvedCredentialService.registerWithClaim(this.codeStepUsername, { claimCode: code })
  }

  /** Skip, or done: land where login was going. Never blocks the user. */
  finishCodeStep() {
    this.codeStepMode = false
    this.router.navigate([this.codeStepThen || '/'])
  }
}


