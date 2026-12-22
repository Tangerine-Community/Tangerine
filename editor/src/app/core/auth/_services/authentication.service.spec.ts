import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { AuthenticationService } from './authentication.service';
import { UserService } from './user.service';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';

/**
 * Cookie session on the client: setTokens never persists the raw JWT, isLoggedIn treats an
 * expired token as logged-out, and logout expires the cookie and clears local identity.
 */

// A JWT is header.payload.signature, each base64url. jwt-decode only reads the payload, so a real
// signature is unnecessary here.
function makeToken(payload: object): string {
  const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`;
}

describe('AuthenticationService (cookie session)', () => {
  let service: AuthenticationService;
  let httpMock: HttpTestingController;
  const userServiceStub = { getMyUser: async () => ({ _id: 'user-1' }) };
  const errorHandlerStub = { handleError: () => {} };

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        AuthenticationService,
        { provide: UserService, useValue: userServiceStub },
        { provide: TangyErrorHandler, useValue: errorHandlerStub },
      ],
    });
    service = TestBed.inject(AuthenticationService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => localStorage.clear());

  it('setTokens keeps identity/permissions/exp but NEVER the raw token', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = makeToken({ username: 'alice', permissions: { sitewidePermissions: ['a'] }, exp });
    await service.setTokens(token);

    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user_id')).toBe('alice');
    expect(JSON.parse(localStorage.getItem('permissions'))).toEqual({ sitewidePermissions: ['a'] });
    expect(localStorage.getItem('token_exp')).toBe(String(exp * 1000));
  });

  it('isLoggedIn is true with identity and a future expiry', async () => {
    localStorage.setItem('user_id', 'alice');
    localStorage.setItem('token_exp', String(Date.now() + 3600_000));
    expect(await service.isLoggedIn()).toBe(true);
  });

  it('isLoggedIn is false once the expiry has passed (the CSV-download bug)', async () => {
    localStorage.setItem('user_id', 'alice');
    localStorage.setItem('token_exp', String(Date.now() - 1000));
    expect(await service.isLoggedIn()).toBe(false);
  });

  it('isLoggedIn is false with no identity', async () => {
    expect(await service.isLoggedIn()).toBe(false);
  });

  it('logout POSTs /logout (to expire the httpOnly cookie) and clears local identity', async () => {
    localStorage.setItem('user_id', 'alice');
    localStorage.setItem('token_exp', String(Date.now() + 3600_000));

    const done = service.logout();
    const req = httpMock.expectOne('/logout');
    expect(req.request.method).toBe('POST');
    req.flush({});
    await done;

    expect(localStorage.getItem('user_id')).toBeNull();
    expect(localStorage.getItem('token_exp')).toBeNull();
    expect(await service.isLoggedIn()).toBe(false);
  });

  // "Access denied while logged in", the two remaining causes. An extend sent after the token expired
  // is refused, and the editor used to swallow that and keep showing a dead session. And a CSV
  // download is a plain link, so no route guard ran before it hit the server with the dead cookie.
  it('extendUserSession that the server refuses logs out instead of keeping a dead session', async () => {
    localStorage.setItem('user_id', 'alice');
    localStorage.setItem('token_exp', String(Date.now() - 1000));

    const done = service.extendUserSession();
    httpMock.expectOne('/extendSession').flush({ error: 'expired' }, { status: 401, statusText: 'Unauthorized' });
    await Promise.resolve();
    httpMock.expectOne('/logout').flush({});
    expect(await done).toBe(false);
    expect(localStorage.getItem('user_id')).toBeNull();
  });

  // Owner 2026-11-17: a server that cannot read its database (503), or no network at all (0), is not a
  // refusal. Logging out then threw away a live session and any unsaved editor work.
  for (const status of [503, 0]) {
    it(`extendUserSession that fails with ${status} keeps the session, says so, and does not log out`, async () => {
      localStorage.setItem('user_id', 'alice');
      localStorage.setItem('token_exp', String(Date.now() + 60000));
      const shown = spyOn(errorHandlerStub, 'handleError');
      const done = service.extendUserSession();
      httpMock.expectOne('/extendSession').flush({ error: 'users_db_unavailable' }, { status, statusText: 'x' });
      expect(await done).toBe(false);
      httpMock.expectNone('/logout');
      expect(localStorage.getItem('user_id')).toBe('alice');
      expect(shown).toHaveBeenCalled();
    });
  }

  it('extendUserSession that succeeds keeps the session and moves the expiry', async () => {
    localStorage.setItem('user_id', 'alice');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const done = service.extendUserSession();
    httpMock.expectOne('/extendSession').flush({ data: { token: makeToken({ username: 'alice', permissions: {}, exp }) } });
    expect(await done).toBe(true);
    expect(localStorage.getItem('token_exp')).toBe(String(exp * 1000));
  });

  it('guardDownload lets a download through on a live session', () => {
    localStorage.setItem('user_id', 'alice');
    localStorage.setItem('token_exp', String(Date.now() + 3600_000));
    const event = jasmine.createSpyObj('event', ['preventDefault']);
    expect(service.guardDownload(event)).toBe(true);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('guardDownload stops a download on an expired session and logs out', async () => {
    localStorage.setItem('user_id', 'alice');
    localStorage.setItem('token_exp', String(Date.now() - 1000));
    const event = jasmine.createSpyObj('event', ['preventDefault']);
    expect(service.guardDownload(event)).toBe(false);
    expect(event.preventDefault).toHaveBeenCalled();
    httpMock.expectOne('/logout').flush({});
  });

  afterEach(() => httpMock.verify());
});

/**
 * Role saves can now fail with 404 (role gone), 409 (group kept changing) or 504 (database slow). The
 * service used to show nothing for those and return undefined, and the screen then said "Role Updated
 * Successfully". It must show the save error and reject, so the screen can stop.
 */
describe('AuthenticationService role saves that fail', () => {
  let service: AuthenticationService;
  let httpMock: HttpTestingController;
  let shown: string[];

  beforeEach(() => {
    shown = [];
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        AuthenticationService,
        { provide: UserService, useValue: { getMyUser: async () => ({ _id: 'user-1' }) } },
        { provide: TangyErrorHandler, useValue: { handleError: (m: string) => shown.push(m) } },
      ],
    });
    service = TestBed.inject(AuthenticationService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  for (const status of [404, 500, 504]) {
    it(`updateRoleInGroup shows the save error and rejects on HTTP ${status}`, async () => {
      const pending = service.updateRoleInGroup('group-a', { role: 'Admin', permissions: [] });
      httpMock.expectOne('/permissions/updateRoleInGroup/group-a').flush('Could not update role', { status, statusText: 'x' });
      let rejected = false;
      try { await pending; } catch (e) { rejected = true; }
      expect(rejected).toBe(true);
      expect(shown).toContain('Error saving. Please try again.');
    });
  }

  it('addNewRoleToGroup rejects when the save failed', async () => {
    const pending = service.addNewRoleToGroup('group-a', { role: 'Teacher', permissions: [] });
    httpMock.expectOne('/permissions/addRoleToGroup/group-a').flush('Could not add role', { status: 504, statusText: 'x' });
    let rejected = false;
    try { await pending; } catch (e) { rejected = true; }
    expect(rejected).toBe(true);
    expect(shown).toContain('Error saving. Please try again.');
  });

  afterEach(() => httpMock.verify());
});
