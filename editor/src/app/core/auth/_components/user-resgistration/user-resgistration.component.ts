import { Component, OnInit, AfterContentInit, ViewChild } from '@angular/core';
import { NgModel } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { TangyErrorHandler } from '../../../../shared/_services/tangy-error-handler.service';
import { _TRANSLATE } from '../../../../shared/_services/translation-marker';
import { UserService } from '../../_services/user.service';
import { passwordPolicyError } from '../../_services/password-policy';
// The one copy of the rule the server's /users/register-user enforces; see the module header.
import { sanitizeNewUsername, validateNewUsername, usernameProblemMessage } from '../../../../../../../shared/identity/username-rule';
import { User } from './user.model.interface';
import {ActivatedRoute} from '@angular/router';


@Component({
  standalone: false,
  selector: 'app-user-resgistration',
  templateUrl: './user-resgistration.component.html',
  styleUrls: ['./user-resgistration.component.css']
})
export class UserResgistrationComponent implements OnInit, AfterContentInit {

  user: User = {
    username: '',
    password: '',
    email: '',
    firstName: '',
    lastName: ''
  };
  userExists: boolean = null;
  // The server could not answer; REGISTER stays blocked until a check succeeds.
  usernameCheckFailed = false;
  userNameUnavailableMessage = { type: 'error', message: _TRANSLATE('Username Unavailable') };
  userNameAvailableMessage = { type: 'success', message: _TRANSLATE('Username Available') };
  couldNotCreateUserMessage = { type: 'error', message: _TRANSLATE('Could Not Create User') };
  id: string;
  passwordPolicy: string;
  passwordRecipe = '';
  usernameProblem = '';
  @ViewChild('password', { static: true }) passwordModel: NgModel;
  @ViewChild('username', { static: true }) usernameModel: NgModel;
  @ViewChild('confirmPassword', { static: true }) confirmPasswordModel: NgModel;

  constructor(private userService: UserService, private errorHandler: TangyErrorHandler, private route: ActivatedRoute,
              private httpClient: HttpClient) { }

  async ngOnInit() {
    this.passwordModel.control.addValidators(control => passwordPolicyError(control.value, this.passwordPolicy));
    // A mismatch must make the control invalid, or mat-form-field never shows "Passwords do not match".
    this.confirmPasswordModel.control.addValidators(control =>
      control.value && control.value !== this.passwordModel.value ? { mismatch: true } : null);
    this.passwordModel.control.valueChanges.subscribe(() => this.confirmPasswordModel.control.updateValueAndValidity());
    // Empty is left to `required`.
    this.usernameModel.control.addValidators(control => {
      const named = validateNewUsername(control.value);
      this.usernameProblem = control.value && !named.ok ? usernameProblemMessage(named) : '';
      return this.usernameProblem ? { usernameRule: true } : null;
    });
    try {
      const result: any = await this.httpClient.get('/configuration/passwordPolicyConfig').toPromise();
      this.passwordPolicy = result.T_PASSWORD_POLICY;
      this.passwordRecipe = result.T_PASSWORD_RECIPE || '';
      this.passwordModel.control.updateValueAndValidity();
    } catch (error) {
      if (typeof error.status === 'undefined') {
        this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
      }
    }
  }

  async ngAfterContentInit() {
    this.route.params.subscribe(async params => {
      this.id = params.id;
      // await this.userService.doesUserExist(this.id);
    })
  }

  async createUser() {
    try {
      delete this.user.confirmPassword;
      const userData = Object.assign({}, this.user);
      if (await this.doesUserExist(this.user.username) === false) {
        const result: any = await this.userService.createUser(userData);
        if (result && result.statusCode && result.statusCode === 200) {
          this.errorHandler.handleError(_TRANSLATE('User Created Succesfully'));
          this.user = {
            username: '',
            password: '',
            email: '',
            firstName: '',
            lastName: ''
          };
        } else {
          this.errorHandler.handleError(_TRANSLATE('Could Not Create User'));
        }
        return result;
      }
    } catch (error) {
      this.errorHandler.handleError(_TRANSLATE('Could Not Create User'));
    }
  }

  async doesUserExist(username: string) {
    try {
      // Show and check the name the server will store: trimmed, spaces to underscores, lower-case.
      this.user.username = sanitizeNewUsername(username);
      this.usernameCheckFailed = false;
      if (validateNewUsername(this.user.username).ok) {
        this.userExists = <boolean>await this.userService.doesUserExist(this.user.username);
        return this.userExists;
      } else {
        this.userExists = null;
        return this.userExists;
      }
    } catch (error) {
      console.error(error);
      this.userExists = null;
      this.usernameCheckFailed = true;
      return null;
    }
  }

}
