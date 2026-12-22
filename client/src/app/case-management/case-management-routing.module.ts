import { NgModule } from '@angular/core';
import { RouterModule } from '@angular/router';

import { LoginGuard } from '../shared/_guards/login-guard.service';
import { CreateProfileGuardService } from '../shared/_guards/create-profile-guard.service';
import { FormListComponent } from './form-list/form-list.component';
import { FormRecordsComponent } from './form-records/form-records.component';
import { CaseDetailsComponent } from './case-details/case-details.component';

const routes = [{
  path: 'case-details',
  component: CaseDetailsComponent,
  canActivate: [LoginGuard, CreateProfileGuardService]
}, {
  path: 'forms-list',
  component: FormListComponent,
  canActivate: [LoginGuard, CreateProfileGuardService]
}, {
  path: 'forms-records',
  component: FormRecordsComponent,
  canActivate: [LoginGuard, CreateProfileGuardService]
}];
@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
  declarations: []
})
export class CaseManagementRoutingModule { }
