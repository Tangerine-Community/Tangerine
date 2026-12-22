import { NO_ERRORS_SCHEMA, ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { AppComponent } from './app.component';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { MediaMatcher } from '@angular/cdk/layout';
import { MatDialog } from '@angular/material/dialog';
import { NgxPermissionsService } from 'ngx-permissions';
import { WindowRef } from './core/window-ref.service';
import { UserService } from './core/auth/_services/user.service';
import { AuthenticationService } from './core/auth/_services/authentication.service';
import { AppConfigService } from './shared/_services/app-config.service';
import { MenuService } from './shared/_services/menu.service';
import { ProcessMonitorService } from './shared/_services/process-monitor.service';
import { TangyFormService } from './tangy-forms/tangy-form.service';
import { TangyFormsInfoService } from './tangy-forms/tangy-forms-info-service';
import { CaseService } from './case/services/case.service';
import { CasesService } from './case/services/cases.service';
import { CaseDefinitionsService } from './case/services/case-definitions.service';
import { AppDialogService } from './shared/_services/app-dialog.service';

/**
 * Session-timeout and logout behaviour, driven off the stored token_exp (the token is httpOnly).
 * The heavy template is overridden away; only the constructor and these two methods run.
 */
describe('AppComponent (session timeout + logout)', () => {
  let component: AppComponent;
  let auth: jasmine.SpyObj<AuthenticationService>;
  let router: jasmine.SpyObj<Router>;
  let permissions: jasmine.SpyObj<NgxPermissionsService>;
  let appDialog: jasmine.SpyObj<AppDialogService>;

  beforeEach(() => {
    localStorage.clear();
    auth = jasmine.createSpyObj('AuthenticationService',
      ['logout', 'extendUserSession'], { currentUserLoggedIn$: new Subject() });
    auth.logout.and.resolveTo();
    auth.extendUserSession.and.resolveTo(true);
    router = jasmine.createSpyObj('Router', ['navigate']);
    appDialog = jasmine.createSpyObj('AppDialogService', ['confirm', 'alert']);
    permissions = jasmine.createSpyObj('NgxPermissionsService',
      ['flushPermissions', 'getPermissions', 'loadPermissions']);

    const mq = { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
    const stub = (methods: string[] = []) => jasmine.createSpyObj('stub', methods.length ? methods : ['noop']);

    TestBed.configureTestingModule({
      declarations: [AppComponent],
      providers: [
        { provide: AuthenticationService, useValue: auth },
        { provide: Router, useValue: router },
        { provide: NgxPermissionsService, useValue: permissions },
        { provide: HttpClient, useValue: {} },
        { provide: WindowRef, useValue: { nativeWindow: window } },
        { provide: UserService, useValue: {} },
        { provide: MenuService, useValue: {} },
        { provide: TangyFormService, useValue: { initialize() {} } },
        { provide: CaseService, useValue: {} },
        { provide: CaseDefinitionsService, useValue: {} },
        { provide: TangyFormsInfoService, useValue: {} },
        { provide: CasesService, useValue: {} },
        { provide: TranslateService, useValue: { setDefaultLang() {}, use() {} } },
        { provide: ChangeDetectorRef, useValue: { detectChanges() {} } },
        { provide: MediaMatcher, useValue: { matchMedia: () => mq } },
        { provide: AppConfigService, useValue: { getTranslations: async () => ({}), getAppConfig: async () => ({}) } },
        { provide: ProcessMonitorService, useValue: { change: new Subject(), start: () => ({ id: '1' }), stop() {}, processes: [] } },
        { provide: MatDialog, useValue: { closeAll() {}, open() {} } },
        { provide: AppDialogService, useValue: appDialog },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    TestBed.overrideComponent(AppComponent, { set: { template: '' } });
    component = TestBed.createComponent(AppComponent).componentInstance;
  });

  it('logout expires the session and returns to /login', async () => {
    await component.logout();
    expect(auth.logout).toHaveBeenCalled();
    expect(permissions.flushPermissions).toHaveBeenCalled();
    expect(component.loggedIn).toBe(false);
    expect(router.navigate).toHaveBeenCalledWith(['/login']);
  });

  it('sessionTimeoutCheck does nothing without a stored expiry', async () => {
    await component.sessionTimeoutCheck();
    expect(appDialog.confirm).not.toHaveBeenCalled();
    expect(auth.extendUserSession).not.toHaveBeenCalled();
  });

  it('within 15 min of expiry, accepting the prompt extends the session', async () => {
    localStorage.setItem('token_exp', String(Date.now() + 5 * 60 * 1000)); // 5 min out → inside warning window
    appDialog.confirm.and.resolveTo(true);
    await component.sessionTimeoutCheck();
    expect(auth.extendUserSession).toHaveBeenCalled();
    expect(auth.logout).not.toHaveBeenCalled();
    expect(component.isConfirmDialogActive).toBe(false);
  });

  it('within 15 min of expiry, declining the prompt logs out', async () => {
    localStorage.setItem('token_exp', String(Date.now() + 5 * 60 * 1000));
    appDialog.confirm.and.resolveTo(false);
    await component.sessionTimeoutCheck();
    expect(auth.logout).toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/login']);
  });

  it('leaves a healthy session alone (expiry far in the future)', async () => {
    localStorage.setItem('token_exp', String(Date.now() + 60 * 60 * 1000)); // 1h out
    await component.sessionTimeoutCheck();
    expect(appDialog.confirm).not.toHaveBeenCalled();
    expect(auth.logout).not.toHaveBeenCalled();
  });
});
