import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { UserService } from './user.service';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';

/**
 * getMyUser returns the built-in profile only when the server says the signed-in user is the superuser.
 */
describe('UserService.getMyUser superuser check', () => {
  let service: UserService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [UserService, { provide: TangyErrorHandler, useValue: { handleError: () => {} } }],
    });
    service = TestBed.inject(UserService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => { httpMock.verify(); localStorage.clear(); });

  const settle = () => new Promise(resolve => setTimeout(resolve));

  it('returns the built-in profile for a renamed superuser without reading a user doc', async () => {
    localStorage.setItem('user_id', 'rootadmin');
    const result = service.getMyUser();
    await settle();
    httpMock.expectOne('/users/isSuperAdminUser/rootadmin').flush({ data: true });
    const user: any = await result;
    expect(user.username).toBe('rootadmin');
    expect(user._id).toBe('rootadmin');
  });

  it('reads the user doc for an ordinary account named user1', async () => {
    localStorage.setItem('user_id', 'user1');
    const result = service.getMyUser();
    await settle();
    httpMock.expectOne('/users/isSuperAdminUser/user1').flush({ data: false });
    await settle();
    httpMock.expectOne('/users/findMyUser/').flush({ data: { username: 'user1', _id: 'org.couchdb.user:user1' } });
    const user: any = await result;
    expect(user._id).toBe('org.couchdb.user:user1');
  });
});
