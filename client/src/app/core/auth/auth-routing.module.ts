import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { LoginComponent } from './login/login.component';
import { RegistrationComponent } from './registration/registration.component';
// Improved SP1 (S3c, D68): improved-mode self-registration wizard route.
import { SelfRegistrationComponent } from './self-registration/self-registration.component';
// Improved SP1 (D66): cross-device "sign in with existing account" route.
import { AccountSigninComponent } from './account-signin/account-signin.component';
import { LoginGuard } from '../../shared/_guards/login-guard.service';

// @TODO Add edit-profile component.
// import { EditProfileComponent } from './edit-profile/edit-profile.component';
const routes: Routes = [{
  path: 'login',
  component: LoginComponent
}, {
  path: 'register',
  component: RegistrationComponent
}, {
  path: 'self-register',
  component: SelfRegistrationComponent
}, {
  path: 'account-signin',
  component: AccountSigninComponent
}
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule]
})
export class AuthRoutingModule { }
