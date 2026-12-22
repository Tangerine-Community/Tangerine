import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { LoginGuard } from './login-guard.service';
import { AuthenticationService } from '../_services/authentication.service';

/**
 * LoginGuard lets a live session onto protected screens; an expired or absent one is
 * bounced to /login with a returnUrl (isLoggedIn reflects token_exp).
 */
describe('LoginGuard (route access to dashboard / download-csv / uploads)', () => {
  let guard: LoginGuard;
  let auth: jasmine.SpyObj<AuthenticationService>;
  let router: jasmine.SpyObj<Router>;

  beforeEach(() => {
    auth = jasmine.createSpyObj('AuthenticationService', ['isLoggedIn']);
    router = jasmine.createSpyObj('Router', ['navigate']);
    TestBed.configureTestingModule({
      providers: [
        LoginGuard,
        { provide: AuthenticationService, useValue: auth },
        { provide: Router, useValue: router },
      ],
    });
    guard = TestBed.inject(LoginGuard);
  });

  const routeFor = (url: string) => ({ } as any);
  const stateFor = (url: string) => ({ url } as any);

  it('grants access to a protected screen when the session is live', async () => {
    auth.isLoggedIn.and.resolveTo(true);
    const ok = await guard.canActivate(routeFor('/groups/g1/dashboard'), stateFor('/groups/g1/dashboard'));
    expect(ok).toBe(true);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('denies access and redirects to /login with a returnUrl when the session is dead', async () => {
    auth.isLoggedIn.and.resolveTo(false);
    const url = '/groups/g1/data/download-csv/form-1';
    const ok = await guard.canActivate(routeFor(url), stateFor(url));
    expect(ok).toBe(false);
    expect(router.navigate).toHaveBeenCalledWith(['login'], { queryParams: { returnUrl: url } });
  });
});
