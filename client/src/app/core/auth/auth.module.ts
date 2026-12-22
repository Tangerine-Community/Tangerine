import { CommonModule } from '@angular/common';
import { NgModule, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle'
import { MatSelectModule } from '@angular/material/select';

import { AuthRoutingModule } from './auth-routing.module';
import { LoginComponent } from './login/login.component';
import { RegistrationComponent } from './registration/registration.component';
// Improved SP1 (S3c, D68): the improved-mode self-registration wizard — a NEW component; the
// legacy RegistrationComponent stays untouched and keeps serving legacy groups.
import { SelfRegistrationComponent } from './self-registration/self-registration.component';
// Improved SP1 (D66): cross-device "sign in with existing account".
import { AccountSigninComponent } from './account-signin/account-signin.component';
import { SharedModule } from '../../shared/shared.module';

@NgModule({
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  imports: [
    CommonModule,
    MatInputModule,
    MatButtonModule,
    MatSelectModule,
    MatSlideToggleModule,
    FormsModule,
    ReactiveFormsModule,
    AuthRoutingModule,
    SharedModule
  ],
  declarations: [LoginComponent, RegistrationComponent, SelfRegistrationComponent, AccountSigninComponent]
})
export class AuthModule { }
