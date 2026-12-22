import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { Component, OnInit } from '@angular/core';
import { AppConfig } from '../../../../../client/src/app/shared/_classes/app-config.class';
import { Breadcrumb } from 'src/app/shared/_components/breadcrumb/breadcrumb.component';
import { ProcessMonitorService } from 'src/app/shared/_services/process-monitor.service';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import {
  DEFAULT_POLICY, DEFAULT_SETTINGS, MIN_LENGTH_FLOOR, PasswordSettings,
  policyFromSettings, settingsFromPolicy, recipeFromSettings
} from '../../../../../shared/identity/password-rule';

@Component({
  standalone: false,
  selector: 'app-group-device-password-policy',
  templateUrl: './group-device-password-policy.component.html',
  styleUrls: ['./group-device-password-policy.component.css']
})
export class GroupDevicePasswordPolicyComponent implements OnInit {

  title = _TRANSLATE("Password Policy for Device Accounts")
  breadcrumbs:Array<Breadcrumb> = []

  passwordPolicyCategory:string
  minLength:any = DEFAULT_SETTINGS.minLength
  upperAndLower = DEFAULT_SETTINGS.upperAndLower
  requireNumber = DEFAULT_SETTINGS.number
  requireSpecial = DEFAULT_SETTINGS.special
  minLengthFloor = MIN_LENGTH_FLOOR
  handWrittenRule = ''
  passwordPolicyDescription = ''
  accountRecoveryQuestion = ''
  validationError = ''
  statusMessage = ''

  constructor(
    private processMonitor: ProcessMonitorService,
    private http: HttpClient,
    private route: ActivatedRoute
  ) { }

  // The group's own app-config.json, not the editor bundle's (which has none).
  private get appConfigUrl() {
    return `/editor/${this.route.snapshot.paramMap.get('groupId')}/content/app-config.json`
  }

  private get settings(): PasswordSettings {
    return { minLength: Number(this.minLength), upperAndLower: this.upperAndLower, number: this.requireNumber, special: this.requireSpecial }
  }

  async ngOnInit() {
    const process = this.processMonitor.start('group-device-password-policy', _TRANSLATE('Retrieving group device password policy...'))
    this.breadcrumbs = [
      <Breadcrumb>{
        label: _TRANSLATE('Password Policy for Device Accounts'),
        url: `device-password-policy`
      }
    ]
    const appConfig = <AppConfig>await this.http.get(this.appConfigUrl).toPromise()
    let policy = appConfig.passwordPolicy || ''
    let recipe = appConfig.passwordRecipe || ''
    if (!policy) {
      const server: any = await this.http.get('/configuration/passwordPolicyConfig').toPromise().catch(() => ({}))
      policy = (server && server.T_PASSWORD_POLICY) || DEFAULT_POLICY
      recipe = (server && server.T_PASSWORD_POLICY) ? (server.T_PASSWORD_RECIPE || '') : ''
    }
    const settings = settingsFromPolicy(policy)
    this.handWrittenRule = settings ? '' : policy
    this.applySettings(settings || DEFAULT_SETTINGS)
    this.passwordPolicyDescription = (settings && recipe) || recipeFromSettings(this.settings)
    this.accountRecoveryQuestion = appConfig.securityQuestionText || ''
    this.passwordPolicyCategory = appConfig.noPassword ? 'no_password' : 'custom_password_policy'
    this.processMonitor.stop(process.id)
  }

  private applySettings(settings: PasswordSettings) {
    this.minLength = settings.minLength
    this.upperAndLower = settings.upperAndLower
    this.requireNumber = settings.number
    this.requireSpecial = settings.special
  }

  /** Rewrites the description to match the settings on screen. */
  settingsChanged() {
    if (this.lengthError()) { return }
    this.passwordPolicyDescription = recipeFromSettings(this.settings)
  }

  private lengthError(): string {
    const length = Number(this.minLength)
    if (this.minLength === null || this.minLength === '' || !Number.isInteger(length) || length < MIN_LENGTH_FLOOR) {
      return _TRANSLATE('The minimum length must be a whole number, 8 or more.')
    }
    return ''
  }

  /** Returns '' when the form is safe to save. */
  private validate(): string {
    if (!this.passwordPolicyCategory) {
      return _TRANSLATE('Choose a password policy.')
    }
    if (this.passwordPolicyCategory === 'no_password') { return '' }
    const lengthError = this.lengthError()
    if (lengthError) { return lengthError }
    if (!(this.passwordPolicyDescription || '').trim()) {
      return _TRANSLATE('Enter a password policy description. It is the only guidance the tablet shows a user who is choosing a password.')
    }
    return ''
  }

  async submit() {
    this.validationError = this.validate()
    this.statusMessage = ''
    if (this.validationError) { return }
    const process = this.processMonitor.start('group-device-password-policy', _TRANSLATE('Saving...'))
    try {
      await this.save()
      this.handWrittenRule = ''
      this.statusMessage = _TRANSLATE('Saved.')
    } catch (error) {
      console.error(error)
      this.validationError = _TRANSLATE('Could not save the password policy.')
    } finally {
      this.processMonitor.stop(process.id)
    }
  }

  private async save() {
    const appConfig = <AppConfig>await this.http.get(this.appConfigUrl).toPromise()
    if (this.passwordPolicyCategory === 'no_password') {
      appConfig.noPassword = true
      appConfig.passwordPolicy = ''
      appConfig.passwordRecipe = ''
      appConfig.securityQuestionText = ''
    } else {
      appConfig.noPassword = false
      appConfig.passwordPolicy = policyFromSettings(this.settings)
      appConfig.securityQuestionText = this.accountRecoveryQuestion
      appConfig.passwordRecipe = this.passwordPolicyDescription.trim()
    }
    await this.http.post('/editor/file/save', {
      groupId: this.route.snapshot.paramMap.get('groupId'),
      filePath: './app-config.json',
      fileContents: JSON.stringify(appConfig, null, 2)
    }).toPromise()
  }

}
