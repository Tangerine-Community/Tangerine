import { Pipe, PipeTransform, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';
import { UserResgistrationComponent } from './user-resgistration.component';
import { UserService } from '../../_services/user.service';
import { TangyErrorHandler } from '../../../../shared/_services/tangy-error-handler.service';

/**
 * The Add New User form as an admin drives it: fields, red messages, REGISTER enabled state.
 * The username rule is the shared `shared/identity/username-rule.js`, also used by the server route.
 */

@Pipe({ name: 'translate', standalone: false })
class StubTranslatePipe implements PipeTransform { transform(v: any) { return v; } }

// The policy config.defaults.sh ships as T_PASSWORD_POLICY.
const POLICY = '^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[~!@#$%^&\\*()\\-_=+<>,.;:|[\\]{}])(?=.{8,})';
const RECIPE = 'Upper, lower, digit and symbol, eight or more.';
const VALID = {
  username: 'jane_doe', firstName: 'Jane', lastName: 'Doe', email: 'jane+tag@health.clinic',
  password: 'Strong1!pass', confirmPassword: 'Strong1!pass'
};

describe('UserResgistrationComponent (Add New User form)', () => {
  let fixture: ComponentFixture<UserResgistrationComponent>;
  let component: UserResgistrationComponent;
  let http: HttpTestingController;
  let users: jasmine.SpyObj<UserService>;
  let messages: string[];

  beforeEach(async () => {
    users = jasmine.createSpyObj('UserService', ['doesUserExist', 'createUser']);
    users.doesUserExist.and.resolveTo(false);
    users.createUser.and.resolveTo({ statusCode: 200 });
    messages = [];
    await TestBed.configureTestingModule({
      declarations: [UserResgistrationComponent, StubTranslatePipe],
      imports: [FormsModule, HttpClientTestingModule],
      providers: [
        { provide: UserService, useValue: users },
        { provide: TangyErrorHandler, useValue: { handleError: (m: string) => messages.push(m) } },
        { provide: ActivatedRoute, useValue: { params: of({}) } }
      ],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
    fixture = TestBed.createComponent(UserResgistrationComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/configuration/passwordPolicyConfig')
      .flush({ statusCode: 200, T_PASSWORD_POLICY: POLICY, T_PASSWORD_RECIPE: RECIPE });
    await settle();
  });

  afterEach(() => http.verify());

  async function settle() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function type(name: string, value: string) {
    const el: HTMLInputElement = fixture.nativeElement.querySelector(`input[name=${name}]`);
    el.value = value;
    el.dispatchEvent(new Event('input'));
    // The username's availability check runs on blur.
    if (name === 'username') { el.dispatchEvent(new Event('blur')); }
    await settle();
  }

  async function fill(values: { [field: string]: string }) {
    for (const [name, value] of Object.entries(values)) { await type(name, value); }
  }

  const register = (): HTMLButtonElement =>
    Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(b => /REGISTER/.test(b.textContent));

  const shown = (): string[] =>
    Array.from(fixture.nativeElement.querySelectorAll('mat-error') as NodeListOf<HTMLElement>)
      .map(e => e.textContent.trim());

  it('enables REGISTER for a complete, valid form', async () => {
    await fill(VALID);
    expect(register().disabled).toBe(false);
    expect(shown()).toEqual(['Username Available']);
  });

  it('keeps REGISTER disabled on an empty form', async () => {
    expect(register().disabled).toBe(true);
  });

  for (const field of Object.keys(VALID)) {
    it(`keeps REGISTER disabled while ${field} is empty`, async () => {
      await fill({ ...VALID, [field]: '' });
      expect(register().disabled).toBe(true);
    });
  }

  describe('email', () => {
    for (const email of ['a@b.ai', 'x@y.es', 'first.last@sub-domain.example.org', 'jane+tag@health.clinic']) {
      it(`admits ${email}`, async () => {
        await fill({ ...VALID, email });
        expect(register().disabled).toBe(false);
        expect(shown()).not.toContain('Please enter a valid email address');
      });
    }

    for (const email of ['not-an-email', 'a@b', 'a@b.c', 'a b@c.com', '@example.com', 'a@@b.com']) {
      it(`refuses ${email} with a red message`, async () => {
        await fill({ ...VALID, email });
        expect(register().disabled).toBe(true);
        expect(shown()).toContain('Please enter a valid email address');
      });
    }
  });

  describe('password', () => {
    for (const password of ['weakpass', 'Short1!', 'NoSymbol1a', 'alllower1!', 'ALLUPPER1!', 'NoDigits!!']) {
      it(`marks ${password} as not meeting the policy, with the recipe`, async () => {
        await fill({ ...VALID, password, confirmPassword: password });
        expect(register().disabled).toBe(true);
        expect(shown()).toContain(`Password is not strong enough. ${RECIPE}`);
      });
    }

    it('clears the mark once the password meets the policy', async () => {
      await fill({ ...VALID, password: 'weakpass', confirmPassword: 'weakpass' });
      await fill({ password: VALID.password, confirmPassword: VALID.confirmPassword });
      expect(register().disabled).toBe(false);
      expect(shown().some(m => m.startsWith('Password is not strong enough'))).toBe(false);
    });

    // mat-form-field shows a mat-error only while its control is INVALID, which the stubbed schema
    // here does not reproduce -- so the control's own state is asserted too.
    const confirmInvalid = () =>
      fixture.nativeElement.querySelector('input[name=confirmPassword]').classList.contains('ng-invalid');

    it('says the passwords do not match and keeps REGISTER disabled', async () => {
      await fill({ ...VALID, confirmPassword: 'Strong1!pasS' });
      expect(shown()).toContain('Passwords do not match');
      expect(confirmInvalid()).toBe(true);
      expect(register().disabled).toBe(true);
    });

    it('re-judges the confirmation when the password changes after it', async () => {
      await fill(VALID);
      await type('password', 'Other1!pass');
      expect(confirmInvalid()).toBe(true);
      await type('password', VALID.password);
      expect(confirmInvalid()).toBe(false);
      expect(register().disabled).toBe(false);
    });
  });

  describe('username', () => {
    it('says a taken username is unavailable and keeps REGISTER disabled', async () => {
      users.doesUserExist.and.resolveTo(true);
      await fill(VALID);
      expect(shown()).toContain('Username Unavailable');
      expect(register().disabled).toBe(true);
    });

    // The check failing is not an answer about the name: say so and keep REGISTER blocked until a check succeeds.
    it('says the check could not run, and keeps REGISTER disabled', async () => {
      users.doesUserExist.and.rejectWith({ status: 503 });
      await fill(VALID);
      expect(shown()).toContain('Could not check the username. Please try again.');
      expect(shown()).not.toContain('Username Available');
      expect(shown()).not.toContain('Username Unavailable');
      expect(register().disabled).toBe(true);
    });

    it('does not create the user when the check fails at submit', async () => {
      users.doesUserExist.and.rejectWith({ status: 503 });
      Object.assign(component.user, VALID);
      await component.createUser();
      expect(users.createUser).not.toHaveBeenCalled();
    });

    it('ADMIT: a check that succeeds after a failure clears the message and enables REGISTER', async () => {
      users.doesUserExist.and.rejectWith({ status: 503 });
      await fill(VALID);
      users.doesUserExist.and.resolveTo(false);
      await type('username', VALID.username);
      expect(shown()).not.toContain('Could not check the username. Please try again.');
      expect(register().disabled).toBe(false);
    });

    for (const [typed, stored] of [
      ['  Jane Doe  ', 'jane_doe'],
      ['Jane\tDoe', 'jane_doe'],
      ['jane   doe', 'jane_doe'],
      ['JANE.DOE', 'jane.doe']
    ]) {
      it(`sanitizes ${JSON.stringify(typed)} to ${stored} the way the server stores it, and checks THAT name`, async () => {
        await fill({ ...VALID, username: typed });
        expect(component.user.username).toBe(stored);
        expect(users.doesUserExist).toHaveBeenCalledWith(stored);
        expect(register().disabled).toBe(false);
      });
    }

    for (const [typed, problem] of [
      ['ab', 'A username needs at least 3 characters.'],
      ['josé', 'A username cannot contain the character "é".'],
      ['jane@doe', 'A username cannot contain the character "@".'],
      ['a/b/c', 'A username cannot contain the character "/".'],
      ['.jane', 'A username has to start with a letter or a digit.'],
      ['x'.repeat(65), 'A username cannot be longer than 64 characters.']
    ]) {
      it(`refuses ${JSON.stringify(typed.length > 20 ? typed.slice(0, 8) + '...' : typed)} with why`, async () => {
        await fill({ ...VALID, username: typed });
        expect(register().disabled).toBe(true);
        expect(shown().some(m => m.startsWith(problem))).toBe(true);
      });
    }
  });

  describe('REGISTER', () => {
    it('sends the form without confirmPassword and reports success', async () => {
      await fill(VALID);
      register().click();
      await settle();
      expect(users.createUser).toHaveBeenCalledWith({
        username: 'jane_doe', firstName: 'Jane', lastName: 'Doe', email: 'jane+tag@health.clinic', password: 'Strong1!pass'
      });
      expect(messages).toContain('User Created Succesfully');
    });

    it('reports a server refusal', async () => {
      users.createUser.and.resolveTo(undefined);
      await fill(VALID);
      register().click();
      await settle();
      expect(messages).toContain('Could Not Create User');
    });
  });
});
