/**
 * Sign in with an existing central account on a second device: adopts the bound profile (never mints a duplicate)
 * and provisions a local lockbox. A 409 must_change_password switches to force-change mode. Improved mode only.
 */
import { Component, OnInit } from '@angular/core'
import { ActivatedRoute, Router } from '@angular/router'
import { AppConfigService } from '../../../shared/_services/app-config.service'
import { UserService } from '../../../shared/_services/user.service'
import { ImprovedCredentialService } from '../../../sync/improved-credential.service'
import { SyncingService } from '../../sync-records/_services/syncing.service'
import { UserSignup } from '../../../shared/_classes/user-signup.class'
import { _TRANSLATE } from '../../../shared/translation-marker'
import { otherGroupMessage, lockedMessage } from '../login/login-failure'
import { passwordMeetsRule } from '../password-rule'

@Component({
  standalone: false,
  selector: 'app-account-signin',
  templateUrl: './account-signin.component.html',
  styleUrls: ['./account-signin.component.css']
})
export class AccountSigninComponent implements OnInit {
  username = ''
  password = ''
  hidePassword = true
  busy = false
  errorMessage = ''
  homeUrl = '/'

  // D67a force-change state — entered when the server returns 409 must_change_password. `password`
  // holds the temp password the user just typed; they set a new one here.
  mustChange = false
  newPassword = ''
  confirmPassword = ''
  hideNewPassword = true
  weakPassword = false

  // Group password policy for device accounts (Configure → Password Policy for Device Accounts).
  // Empty policy ⇒ no strength constraint; noPassword ⇒ blank allowed. Mirrors the wizard.
  private passwordPolicy = ''
  passwordRecipe = ''
  private noPassword = false
  // D67a enforcement — set when the app routed here because an admin RESET this user's password, so
  // the screen can prefill the username and explain why the user landed here.
  forced = false

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private appConfigService: AppConfigService,
    private userService: UserService,
    private improvedCredentialService: ImprovedCredentialService,
    private syncingService: SyncingService
  ) {}

  async ngOnInit() {
    const appConfig = await this.appConfigService.getAppConfig()
    this.homeUrl = appConfig.homeUrl || '/'
    // Guard: this flow only makes sense in improved mode; bounce legacy installs back to login.
    if (appConfig.syncCompatibilityMode !== 'improved') { this.router.navigate(['/login']); return }
    // Adopt the group's device-account password policy (used to validate the force-change).
    this.passwordPolicy = appConfig.passwordPolicy || ''
    this.passwordRecipe = appConfig.passwordRecipe || ''
    this.noPassword = !!appConfig.noPassword
    // D67a — prefill the username + surface the admin-required message when routed here by a reset.
    const params = this.route.snapshot.queryParamMap
    if (params.get('username')) { this.username = params.get('username') }
    this.forced = params.get('forced') === '1'
    // Force a logout first: the shell header reads isLoggedIn independently of the router, so it would show a stale user.
    if (this.userService.isLoggedIn()) { await this.userService.logout(true) }
  }

  get canSubmit(): boolean {
    return !this.busy && !!this.username.trim() && !!this.password
  }

  // A new password must satisfy the GROUP's device-account policy (Configure → Password Policy for
  // Device Accounts), not a hardcoded rule — same source the registration wizard uses. An empty
  // policy imposes no strength requirement; noPassword allows a blank password.
  private isStrong(pw: string): boolean {
    if (this.noPassword) { return true }
    return !!pw && passwordMeetsRule(pw, this.passwordPolicy)
  }

  /** Takes the rule in force from the server, keeping the group's rule when it cannot be read. */
  private async loadPasswordRule() {
    try {
      const rule = await this.improvedCredentialService.getPasswordRule()
      if (rule) { this.passwordPolicy = rule.policy; this.passwordRecipe = rule.recipe }
    } catch (e) { /* keep the group's rule */ }
  }
  get canSubmitNewPassword(): boolean {
    return !this.busy && !!this.newPassword && this.newPassword === this.confirmPassword && this.isStrong(this.newPassword) && this.newPassword !== this.password
  }

  async signIn() {
    if (!this.canSubmit) { return }
    this.busy = true
    this.errorMessage = ''
    const username = this.username.trim()
    try {
      // 1. Verify against the server account store; get the bound profile + a JWT credential.
      const res = await this.improvedCredentialService.accountLogin(username, this.password)
      if (!res.ok) {
        if (res.mustChangePassword) {
          // D67a: admin-provisioned temp password. Switch to force-change mode (keep the temp password
          // in `this.password` as the current one to rotate from).
          await this.loadPasswordRule()
          this.mustChange = true
          this.errorMessage = ''
        } else if (res.invalid) {
          this.errorMessage = _TRANSLATE('Incorrect username or password.')
        } else if (res.locked) {
          this.errorMessage = lockedMessage()
        } else {
          this.errorMessage = _TRANSLATE('Could not reach the server. Check your connection and try again.')
        }
        this.busy = false
        return
      }
      await this.loadPasswordRule()
      if (!passwordMeetsRule(this.password, this.passwordPolicy)) {
        this.weakPassword = true
        this.mustChange = true
        this.busy = false
        return
      }
      await this.completeSignIn(username, this.password, res)
    } catch (e) {
      console.log('AccountSigninComponent.signIn failed: ' + e)
      this.errorMessage = _TRANSLATE('Sign-in failed. Please try again.')
      this.busy = false
    }
  }

  // D67a — submit the new password: rotate it on the server (which also completes the login), then
  // finish locally using the NEW password (that is what the local lockbox is provisioned from).
  async submitNewPassword() {
    if (!this.canSubmitNewPassword) { return }
    this.busy = true
    this.errorMessage = ''
    const username = this.username.trim()
    try {
      const res = await this.improvedCredentialService.changeAccountPassword(username, this.password, this.newPassword)
      if (!res.ok) {
        if (res.invalid) {
          this.errorMessage = _TRANSLATE('The temporary password was incorrect. Start over.')
          this.mustChange = false
        } else if (res.unchanged) {
          this.errorMessage = _TRANSLATE('Choose a password different from the temporary one.')
        } else if (res.weak) {
          this.errorMessage = _TRANSLATE('Password is too weak.')
        } else {
          this.errorMessage = _TRANSLATE('Could not reach the server. Check your connection and try again.')
        }
        this.busy = false
        return
      }
      await this.completeSignIn(username, this.newPassword, res)
    } catch (e) {
      console.log('AccountSigninComponent.submitNewPassword failed: ' + e)
      this.errorMessage = _TRANSLATE('Sign-in failed. Please try again.')
      this.busy = false
    }
  }

  // Shared local completion for a successful sign-in (plain D66 or after D67a change): ensure a local
  // lockbox exists for `effectivePassword`, adopt the bound server profile (no duplicate), log in
  // locally, kick off a best-effort first sync, and land on the home screen.
  private async completeSignIn(username: string, effectivePassword: string, res: { profile?: any, userProfileId?: string }) {
    // Ensure a LOCAL account/lockbox exists for this username on THIS device (clean device ⇒ create;
    // same-device re-signin ⇒ skip). securityQuestionResponse is blank — recovery is via the server
    // account, not the local security answer.
    const usernames = await this.userService.getUsernames()
    // Same name, made by another group's app on this browser: stop before its password is reset and
    // this group's profile is written into its records.
    if (usernames.includes(username) && await this.userService.belongsToAnotherGroup(username)) {
      this.errorMessage = otherGroupMessage()
      this.busy = false
      return
    }
    const created = !usernames.includes(username)
    if (created) {
      await this.userService.create(new UserSignup({
        username, password: effectivePassword, confirmPassword: effectivePassword, securityQuestionResponse: ''
      }))
    } else {
      // Rotate the local password too: the lockbox is still encrypted with the old one, so the local login below would fail.
      if (!(await this.userService.confirmPassword(username, effectivePassword))) {
        await this.userService.changeUserPassword({ username, newPassword: effectivePassword }, undefined)
      }
    }
    // ADOPT the server profile (keeps its _rev → no conflict on first pull), then log in locally.
    if (res.profile && res.profile._id) {
      await this.userService.adoptProfile(username, res.profile)
    } else if (created && res.userProfileId) {
      await this.userService.rekeyProfile(username, res.userProfileId)
    }
    const loggedIn = await this.userService.login(username, effectivePassword)
    if (!loggedIn) {
      this.errorMessage = _TRANSLATE('Signed in on the server but could not open the local account.')
      this.busy = false
      return
    }
    // D67a — the forced password change (if any) is now resolved; clear the local marker so the app
    // stops redirecting this user here on future logins.
    await this.improvedCredentialService.clearForcedPasswordChange(username)
    // First sync in the background (pull the user's in-scope data). Best-effort — never blocks landing.
    this.syncingService.sync(username).catch(e => console.log('D66 first sync after account login: ' + e))
    this.router.navigate([this.homeUrl])
  }

  cancel() { this.router.navigate(['/login']) }
}
