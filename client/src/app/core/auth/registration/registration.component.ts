import { DeviceService } from './../../../device/services/device.service';

import {from as observableFrom,  Observable } from 'rxjs';


import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AppConfigService } from '../../../shared/_services/app-config.service';

import { UserService } from '../../../shared/_services/user.service';
import { _TRANSLATE } from '../../../shared/translation-marker';
import { UserSignup } from 'src/app/shared/_classes/user-signup.class';
import { sanitizeNewUsername, validateNewUsername, usernameProblemMessage } from '../../../../../../shared/identity/username-rule';


@Component({
  standalone: false,
    selector: 'app-registration',
    templateUrl: './registration.component.html',
    styleUrls: ['./registration.component.css']
})
export class RegistrationComponent implements OnInit {

    userSignup:UserSignup = new UserSignup({})
    requiresAdminPassword = false
    isUsernameTaken: boolean;
    // True when the name she TYPED carried a space and the folded name is one the rule
    // accepts. Drives the notice under the field; never stored, and never a second username.
    usernameAdjusted = false
    returnUrl: string;
    statusMessage = { type: '', message: '' };
    disableSubmit = false;
    passwordsDoNotMatchMessage = { type: 'error', message: _TRANSLATE('Passwords do not match') };
    passwordIsNotStrong = { type: 'error', message: _TRANSLATE('Password is not strong enough.') };
    devicePasswordDoesNotMatchMessage = { type: 'error', message: _TRANSLATE('Device password does not match') };
    userNameUnavailableMessage = { type: 'error', message: _TRANSLATE('Username Unavailable') };
    userNameAvailableMessage = { type: 'success', message: _TRANSLATE('Username Available') };
    loginUnsucessfulMessage = { type: 'error', message: _TRANSLATE('Login Unsuccesful') };
    couldNotCreateUserMessage = { type: 'error', message: _TRANSLATE('Could Not Create User') };
    incorrectAdminPassword = { type: 'error', message: _TRANSLATE('Incorrect Admin Password') };
    securityQuestionText: string;
    passwordPolicy: string
    passwordRecipe: string
    noPassword = false
    hidePassword = true
    constructor(
        private userService: UserService,
        private route: ActivatedRoute,
        private router: Router,
        private appConfigService: AppConfigService
    ) {
        this.statusMessage = { type: '', message: '' };
    }
    async ngOnInit() {
        const appConfig = await this.appConfigService.getAppConfig();
        this.noPassword = appConfig.noPassword
        this.requiresAdminPassword = appConfig.syncProtocol === '2' ? true : false
        const homeUrl = appConfig.homeUrl;
        this.securityQuestionText = appConfig.securityQuestionText;
        this.passwordPolicy = appConfig.passwordPolicy;
        this.passwordRecipe = appConfig.passwordRecipe;
        this.passwordIsNotStrong.message = this.passwordIsNotStrong.message + ' ' + _TRANSLATE(this.passwordRecipe)
        this.returnUrl = this.route.snapshot.queryParams['returnUrl'] || homeUrl;
        if (this.userService.isLoggedIn()) {
            this.router.navigate([this.returnUrl]);
        }
    }

    async register() {
        this.disableSubmit = true
        if (!this.userSignup.username) {
            // THE OBJECT FORM, like the refusal below. The template renders
            // `statusMessage.message` inside `[id]="statusMessage.type"`, so a bare string put the
            // sentence where nothing reads it and an empty field was refused in silence.
            this.statusMessage = { type: 'error', message: _TRANSLATE(`Username is required`) }
            this.disableSubmit = false
            return
        }
        // The character rule for a NEW username, from shared/ so this screen and the server agree on
        // what the name IS. A typed space becomes an underscore rather than an error; anything else
        // outside the rule is reported here instead of reaching a document id.
        const named = validateNewUsername(this.userSignup.username)
        if (!named.ok) {
            // Object form, not a string: the template reads `statusMessage.message` and `.type`.
            // Translate each piece whole; `t()` is an exact lookup, so fragments fall back to English.
            this.statusMessage = { type: 'error', message: usernameProblemMessage(named, _TRANSLATE) }
            this.disableSubmit = false
            return
        }
        this.userSignup.username = named.username
        if (!this.noPassword && !this.userSignup.password) {
            this.statusMessage = _TRANSLATE(`Password is required`) 
            this.disableSubmit = false
            return
        }
        if (!this.noPassword && !this.userSignup.confirmPassword) {
            this.statusMessage = _TRANSLATE(`Confirm Password is required`) 
            this.disableSubmit = false
            return
        }
        if (!this.noPassword && !this.userSignup.securityQuestionResponse) {
            this.statusMessage = _TRANSLATE(`Security question is required`) 
            this.disableSubmit = false
            return
        }
        if (this.requiresAdminPassword && !this.userService.confirmPassword('admin', this.userSignup.adminPassword)) {
            this.statusMessage = this.devicePasswordDoesNotMatchMessage
            this.disableSubmit = false
            return
        }
        if (!this.noPassword && this.userSignup.password!==this.userSignup.confirmPassword) {
            this.statusMessage = this.passwordsDoNotMatchMessage
            this.disableSubmit = false
            return
        }
      // const policy = new RegExp('^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#\$%\^&\*])(?=.{8,})');
        const policy = new RegExp(this.passwordPolicy)
        if (!this.noPassword && !policy.test(this.userSignup.password)) {
          this.statusMessage = this.passwordIsNotStrong
          this.disableSubmit = false
          return
        }
        if (!this.isUsernameTaken) {
            try {
                await this.userService.create(this.userSignup)
                await this.loginUserAfterRegistration(this.userSignup.username, this.userSignup.password);
            } catch (error) {
                console.log(error);
                if (error.message === 'Malformed UTF-8 data') {
                  this.statusMessage = this.incorrectAdminPassword;
                } else {
                  this.statusMessage = this.couldNotCreateUserMessage;
                }
                this.disableSubmit = false
            };
        } else {
            this.statusMessage = this.userNameUnavailableMessage;
            this.disableSubmit = false
        }
    }

    async doesUserExist(user) {
      // Probe the name that will be stored: `sanitizeNewUsername` folds whitespace to an underscore,
      // as the server does.
      const asTyped = String(user || '');
      const probed = sanitizeNewUsername(user);
      this.userSignup.username = probed;
      // Tell the user when a space was folded; capitals are not reported (login folds case).
      // Test the name as typed, not a before/after comparison, and skip names `register()` refuses.
      this.usernameAdjusted = /\s/.test(asTyped) && validateNewUsername(probed).ok;
      try {
        let data = await this.userService.isUsernameTaken(probed);
        this.isUsernameTaken = data;
        this.isUsernameTaken ?
            this.statusMessage = this.userNameUnavailableMessage :
            this.statusMessage = this.userNameAvailableMessage;
        return this.isUsernameTaken;

      } catch (error) {
        console.log(error)
      }
    }

    // Prevent native `submit` events from POSTing beause this crashes APKs.
    greaseTrap(event) {
        event.preventDefault()
    }

    async loginUserAfterRegistration(username, password) {
        // The account exists by now; a login that fails (throws OR answers false) must say so
        // rather than move on to the profile screen as if signed in.
        let loggedIn = false
        try {
            loggedIn = await this.userService.login(username, password)
        } catch (error) {
            console.error('Login after registration failed', error)
        }
        if (!loggedIn) {
            this.statusMessage = this.loginUnsucessfulMessage
            return false
        }
        this.router.navigate(['' + '/manage-user-profile']);
        return true
    }

}

