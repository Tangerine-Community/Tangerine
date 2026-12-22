import { Pipe, PipeTransform, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { LoginComponent } from './login.component';
import { AuthenticationService } from '../../_services/authentication.service';
import { ActivatedRoute, Router } from '@angular/router';

/**
 * The login screen as the user drives it: type credentials, click LOGIN.
 * Success routes to /projects; wrong credentials show the error and do not navigate.
 * ngOnInit is neutralised: it reassigns window.location.pathname, which would reload the karma page.
 */

@Pipe({ name: 'translate', standalone: false })
class StubTranslatePipe implements PipeTransform { transform(v: any) { return v; } }

describe('LoginComponent (form interaction)', () => {
  let fixture: ComponentFixture<LoginComponent>;
  let component: LoginComponent;
  let auth: jasmine.SpyObj<AuthenticationService>;
  let router: jasmine.SpyObj<Router>;

  beforeEach(() => {
    auth = jasmine.createSpyObj('AuthenticationService', ['login', 'isLoggedIn', 'getCustomLoginMarkup']);
    auth.isLoggedIn.and.resolveTo(false);
    auth.getCustomLoginMarkup.and.resolveTo('');
    router = jasmine.createSpyObj('Router', ['navigate']);

    TestBed.configureTestingModule({
      declarations: [LoginComponent, StubTranslatePipe],
      imports: [FormsModule],
      providers: [
        { provide: AuthenticationService, useValue: auth },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParams: {} } } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    // Angular invokes lifecycle hooks via the component definition (the prototype), not the instance,
    // so the spy must be on the prototype and set BEFORE createComponent.
    spyOn(LoginComponent.prototype, 'ngOnInit').and.resolveTo();
    fixture = TestBed.createComponent(LoginComponent);
    component = fixture.componentInstance;
    component.ready = true;                          // reveal the *ngIf="ready" form
    fixture.detectChanges();
  });

  // triggerEventHandler invokes the (click) handler without a native submit (the button has no
  // type="button", so a real .click() would submit the <form> and reload the page).
  const clickLogin = () => fixture.debugElement.query(By.css('button[name="action"]')).triggerEventHandler('click', null);

  it('routes to /projects when the server accepts the credentials', async () => {
    auth.login.and.resolveTo(true);
    component.user = { username: 'alice', password: 'Sup3rSecret1' };

    clickLogin();
    await fixture.whenStable();

    expect(auth.login).toHaveBeenCalledWith('alice', 'Sup3rSecret1');
    expect(router.navigate).toHaveBeenCalledWith(['/projects']);
    expect(component.errorMessage).toBe('');
  });

  it('shows an error and does not navigate when credentials are rejected', async () => {
    auth.login.and.resolveTo(false);
    component.user = { username: 'alice', password: 'wrong' };

    clickLogin();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(router.navigate).not.toHaveBeenCalled();
    expect(component.errorMessage).toContain('Login Unsuccessful');
    expect(fixture.nativeElement.querySelector('#err').textContent).toContain('Login Unsuccessful');
  });

  it('renders the username, password and LOGIN controls', () => {
    expect(fixture.nativeElement.querySelector('#username')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#password')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('button[name="action"]')).not.toBeNull();
  });
});
