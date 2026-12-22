// IMPORTED FOR ITS SIDE EFFECT, AND IT MUST COME FIRST: the class services and UserService form
// an import cycle (see teach-api.service.spec.ts), and booting the graph from a spec instead of from
// main.ts throws at module scope.
import '../app.module';
import { VariableService } from './_services/variable.service';
import { TangyFormsPlayerComponent } from '../tangy-forms/tangy-forms-player/tangy-forms-player.component';
import { ClassFormComponent } from '../class/class-form/class-form.component';
import { DashboardService } from '../class/_services/dashboard.service';
import { ClassConfigComponent } from '../class/class-config/class-config.component';
import { SettingsComponent } from '../core/settings/settings/settings.component';
import { TeachApiService } from '../class/_services/teach-api.service';
import { UserProfileComponent } from '../user-profile/user-profile.component';
import { RegistrationComponent } from '../core/auth/registration/registration.component';
import { AppComponent } from '../app.component';

/**
 * A save that does not land must never look done: no success state, no navigation away as if it
 * saved, and no flag left stuck so that every later save silently stops. Each failure case below has
 * its admit case beside it -- a control that crashes would pass every refusal test on its own.
 */

const conflict = () => Object.assign(new Error('conflict'), { status: 409 });
const broken = () => Object.assign(new Error('database closed'), { status: 500 });
const missing = () => Object.assign(new Error('missing'), { status: 404 });

describe('VariableService.set rethrows a write that does not land', () => {
  const service = (put: (doc: any) => Promise<any>) => {
    const svc: any = new VariableService();
    svc.db = { get: async () => ({ _id: 'languageCode', _rev: '1-a', value: 'en' }), put };
    return svc;
  };

  it('a put that fails with anything but a conflict rejects', async () => {
    const svc = service(async () => { throw broken(); });
    await expectAsync(svc.set('languageCode', 'fr')).toBeRejectedWith(jasmine.objectContaining({ status: 500 }));
  });

  it('five conflicts in a row reject instead of returning as if saved', async () => {
    const svc = service(async () => { throw conflict(); });
    await expectAsync(svc.set('languageCode', 'fr')).toBeRejected();
  });

  it('a read that fails with anything but 404 rejects', async () => {
    const svc: any = new VariableService();
    svc.db = { get: async () => { throw broken(); }, put: async () => ({ ok: true }) };
    await expectAsync(svc.set('languageCode', 'fr')).toBeRejectedWith(jasmine.objectContaining({ status: 500 }));
  });

  it('ADMIT: a clean put, a first write (404), and a conflict that clears on retry all resolve', async () => {
    const puts: any[] = [];
    await service(async (doc) => { puts.push(doc); return { ok: true }; }).set('languageCode', 'fr');
    expect(puts[0].value).toBe('fr');

    const fresh: any = new VariableService();
    fresh.db = { get: async () => { throw missing(); }, put: async (doc) => { puts.push(doc); return { ok: true }; } };
    await expectAsync(fresh.set('languageCode', 'sw')).toBeResolved();

    let first = true;
    await expectAsync(service(async () => {
      if (first) { first = false; throw conflict(); }
      return { ok: true };
    }).set('languageCode', 'fr')).toBeResolved();
  });
});

describe('TangyFormsPlayerComponent autosave', () => {
  const player = () => {
    const p: any = Object.create(TangyFormsPlayerComponent.prototype);
    p.throttledSaveFiring = false;
    p.throttledSaveLoaded = false;
    return p;
  };

  it('a failed save clears the in-flight flag, tells the user once, and the next save still runs', async () => {
    const alert = spyOn(window, 'alert');
    const p = player();
    const saves: any[] = [];
    p.saveResponse = async (r) => { saves.push(r); if (saves.length <= 2) { throw broken(); } };
    await p.throttledSaveResponse({ _id: 'a' });
    expect(p.throttledSaveFiring).toBe(false);
    expect(alert).toHaveBeenCalledTimes(1);
    // A second failure in the same streak does not stack a second dialog.
    await p.throttledSaveResponse({ _id: 'a' });
    expect(alert).toHaveBeenCalledTimes(1);
    // ADMIT: the next save runs and clears the failure.
    await p.throttledSaveResponse({ _id: 'a' });
    expect(saves.length).toBe(3);
    expect(await p.savesSettled()).toBe(true);
  });

  it('submit does not proceed while the last save failed', async () => {
    spyOn(window, 'alert');
    const p = player();
    p.saveResponse = async () => { throw broken(); };
    await p.throttledSaveResponse({ _id: 'a' });
    expect(await p.savesSettled()).toBe(false);
  });

  it('ADMIT: a clean save shows nothing and lets submit proceed', async () => {
    const alert = spyOn(window, 'alert');
    const p = player();
    p.saveResponse = async () => ({ ok: true });
    await p.throttledSaveResponse({ _id: 'a' });
    expect(alert).not.toHaveBeenCalled();
    expect(await p.savesSettled()).toBe(true);
  });
});

describe('ClassFormComponent saves', () => {
  const navigate = jasmine.createSpy('navigate');
  const rig = (teach: any = {}) => {
    navigate.calls.reset();
    const c: any = new ClassFormComponent(
      null as any, null as any, { navigate } as any, teach, null as any,
      { get: async () => '0' } as any, { getAppConfig: async () => ({ homeUrl: 'home' }) } as any,
      { detach: () => {} } as any
    );
    c.classUtils = { getInputValues: () => ({}) };
    return c;
  };
  beforeEach(() => { window['eventFormRedirect'] = ''; });

  it('throttledSaveResponse rethrows and does not leave the in-flight flag stuck', async () => {
    const c = rig();
    let calls = 0;
    c.saveResponse = async () => { calls++; if (calls === 1) { throw broken(); } };
    await expectAsync(c.throttledSaveResponse({})).toBeRejected();
    expect(c.throttledSaveFiring).toBe(false);
    // ADMIT: the retry runs rather than waiting forever on the stuck flag.
    await expectAsync(c.throttledSaveResponse({})).toBeResolved();
    expect(calls).toBe(2);
  });

  const registration = () => ({ _id: 'r1', form: { id: 'student-registration' }, items: [] });

  it('a failed form save shows an error and does not navigate away', async () => {
    const alert = spyOn(window, 'alert');
    const c = rig();
    c.throttledSaveResponse = async () => { throw broken(); };
    await c.onAfterSubmit(registration());
    expect(alert).toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ADMIT: a saved form navigates home', async () => {
    const alert = spyOn(window, 'alert');
    const c = rig();
    c.throttledSaveResponse = async () => {};
    await c.onAfterSubmit(registration());
    expect(alert).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['home']);
  });

  const behaviourTeach = (register: any, saveDoc: () => Promise<any>) => ({
    getClassResponse: async () => ({}),
    getClassDoc: async (id: string) => id === 'k1' ? { metadata: { randomId: 'x' } } : null,
    getValue: () => false,
    getContext: async () => ({ classId: 'k1', curriculumId: 'c1' }),
    searchDocs: async () => (register ? [{ doc: register }] : []),
    saveDoc,
  });
  const behaviour = () => ({
    _id: 'b1', form: { id: 'form-internal-behaviour' },
    items: [{ inputs: [{ name: 'form-internal-behaviour_score', value: 18 }] }]
  });
  const register = () => ({ studentBehaviorList: [{ id: 's1' }] });

  it('a behaviour score that does not reach the register shows an error and stays', async () => {
    const alert = spyOn(window, 'alert');
    const c = rig(behaviourTeach(register(), async () => { throw broken(); }));
    c.studentId = 's1';
    c.throttledSaveResponse = async () => {};
    await c.onAfterSubmit(behaviour());
    expect(alert).toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ADMIT: a behaviour score written to the register navigates', async () => {
    const alert = spyOn(window, 'alert');
    const saved: any[] = [];
    const c = rig(behaviourTeach(register(), async () => { saved.push(1); }));
    c.studentId = 's1';
    c.throttledSaveResponse = async () => {};
    await c.onAfterSubmit(behaviour());
    expect(saved.length).toBe(1);
    expect(alert).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalled();
  });

  it('ADMIT: no behaviour register today is not an error (warned, navigates)', async () => {
    const alert = spyOn(window, 'alert');
    const warn = spyOn(console, 'warn');
    const c = rig(behaviourTeach(null, async () => {}));
    c.studentId = 's1';
    c.throttledSaveResponse = async () => {};
    await c.onAfterSubmit(behaviour());
    expect(alert).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalled();
  });

  it('archiveStudent: a failed archive shows an error and does not navigate', async () => {
    spyOn(window, 'confirm').and.returnValue(true);
    const alert = spyOn(window, 'alert');
    const c = rig({ getResponsesByStudentId: async () => [], archiveDoc: async () => { throw broken(); } });
    await c.archiveStudent('s1');
    expect(alert).toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ADMIT: archiveStudent navigates to the dashboard only after the archive lands', async () => {
    spyOn(window, 'confirm').and.returnValue(true);
    const alert = spyOn(window, 'alert');
    const c = rig({ getResponsesByStudentId: async () => [], archiveDoc: async () => ({ ok: true }) });
    await c.archiveStudent('s1');
    expect(alert).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['dashboard']);
  });
});

describe('DashboardService.archiveDoc / enableDoc rethrow', () => {
  const svc = (put: () => Promise<any>) => {
    const s: any = Object.create(DashboardService.prototype);
    s.getUserDB = async () => ({ get: async (id) => ({ _id: id, _rev: '1-a' }), put });
    return s;
  };
  it('a failed put rejects', async () => {
    await expectAsync(svc(async () => { throw broken(); }).archiveDoc('x')).toBeRejected();
    await expectAsync(svc(async () => { throw broken(); }).enableDoc('x')).toBeRejected();
  });
  it('ADMIT: a clean put resolves with its result', async () => {
    expect(await svc(async () => ({ ok: true })).archiveDoc('x')).toEqual({ ok: true });
    expect(await svc(async () => ({ ok: true })).enableDoc('x')).toEqual({ ok: true });
  });
});

describe('ClassConfigComponent.toggleClass', () => {
  const rig = (setClassArchived: () => Promise<any>) => {
    const listed: any[] = [];
    const c: any = new ClassConfigComponent({
      getClassResponse: async () => ({}),
      setClassArchived,
      clearSelection: async () => {},
      listAllClasses: async () => { listed.push(1); return []; },
    } as any);
    return { c, listed };
  };
  it('a failed toggle shows an error and re-reads the classes so the switch shows the truth', async () => {
    const alert = spyOn(window, 'alert');
    const { c, listed } = rig(async () => { throw broken(); });
    await c.toggleClass('k1');
    expect(alert).toHaveBeenCalled();
    expect(listed.length).toBe(1);
  });
  it('ADMIT: a clean toggle shows nothing', async () => {
    const alert = spyOn(window, 'alert');
    const { c } = rig(async () => ({ ok: true }));
    await c.toggleClass('k1');
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('SettingsComponent.toggleClass (the same switch on the Settings screen)', () => {
  const rig = (setClassArchived: () => Promise<any>) => {
    const listed: any[] = [];
    const c: any = Object.create(SettingsComponent.prototype);
    c.teach = {
      getClassResponse: async () => ({}),
      setClassArchived,
      clearSelection: async () => {},
      listAllClasses: async () => { listed.push(1); return []; },
    };
    return { c, listed };
  };
  it('a failed toggle shows an error and re-reads the classes so the switch shows the truth', async () => {
    const alert = spyOn(window, 'alert');
    const { c, listed } = rig(async () => { throw broken(); });
    await c.toggleClass('k1');
    expect(alert).toHaveBeenCalled();
    expect(listed.length).toBe(1);
  });
  it('ADMIT: a clean toggle shows nothing', async () => {
    const alert = spyOn(window, 'alert');
    const { c } = rig(async () => ({ ok: true }));
    await c.toggleClass('k1');
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('TeachApiService register saves refresh _rev; only 404 may be ignored', () => {
  const api = (getDoc: () => Promise<any>) => {
    const saved: any[] = [];
    const t: any = new TeachApiService(
      { getDoc, saveDoc: async (d) => { saved.push(d); return { ok: true }; } } as any,
      null as any, null as any, null as any, null as any, null as any, null as any
    );
    t.stampClassAccess = async () => {};
    return { t, saved };
  };
  for (const method of ['saveAttendance', 'saveBehavior', 'saveScores']) {
    it(method + ': a read that fails with anything but 404 rejects and writes nothing', async () => {
      const { t, saved } = api(async () => { throw broken(); });
      await expectAsync(t[method]({ _id: 'reg' })).toBeRejectedWith(jasmine.objectContaining({ status: 500 }));
      expect(saved.length).toBe(0);
    });
    it(method + ' ADMIT: a 404 (new register) and an existing one both save', async () => {
      const a = api(async () => { throw missing(); });
      await a.t[method]({ _id: 'reg' });
      expect(a.saved.length).toBe(1);
      const b = api(async () => ({ _id: 'reg', _rev: '3-c' }));
      await b.t[method]({ _id: 'reg' });
      expect(b.saved[0]._rev).toBe('3-c');
    });
  }
});

describe('UserProfileComponent.saveProfile', () => {
  const rig = (put: () => Promise<any>) => {
    const navigate = jasmine.createSpy('navigate');
    const c: any = new UserProfileComponent(
      null as any, { navigate } as any, null as any,
      { saveUserAccount: async () => {}, setCurrentUser: async () => {}, getCurrentUser: () => 'u' } as any,
      null as any
    );
    c.returnUrl = 'home';
    const db = { get: async () => ({ _rev: '1-a' }), put };
    return { c, navigate, db };
  };
  it('a failed profile save shows an error and stays on the form', async () => {
    const alert = spyOn(window, 'alert');
    const { c, navigate, db } = rig(async () => { throw broken(); });
    await c.saveProfile(db, { _id: 'p' }, { initialProfileComplete: true });
    expect(alert).toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
  it('ADMIT: a saved profile navigates on', async () => {
    const alert = spyOn(window, 'alert');
    const { c, navigate, db } = rig(async () => ({ ok: true }));
    await c.saveProfile(db, { _id: 'p' }, { initialProfileComplete: true });
    expect(alert).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['home']);
  });
});

describe('RegistrationComponent.loginUserAfterRegistration', () => {
  const rig = (login: () => Promise<any>) => {
    const c: any = Object.create(RegistrationComponent.prototype);
    c.loginUnsucessfulMessage = { type: 'error', message: 'Login Unsuccesful' };
    c.statusMessage = { type: '', message: '' };
    c.userService = { login };
    c.router = { navigate: jasmine.createSpy('navigate') };
    return c;
  };
  it('a login that throws shows the login error and does not navigate', async () => {
    const c = rig(async () => { throw broken(); });
    await c.loginUserAfterRegistration('u', 'p');
    expect(c.statusMessage).toBe(c.loginUnsucessfulMessage);
    expect(c.router.navigate).not.toHaveBeenCalled();
  });
  it('a login that answers false shows the login error and does not navigate', async () => {
    const c = rig(async () => false);
    await c.loginUserAfterRegistration('u', 'p');
    expect(c.statusMessage).toBe(c.loginUnsucessfulMessage);
    expect(c.router.navigate).not.toHaveBeenCalled();
  });
  it('ADMIT: a login that lands navigates to the profile', async () => {
    const c = rig(async () => true);
    await c.loginUserAfterRegistration('u', 'p');
    expect(c.router.navigate).toHaveBeenCalled();
  });
});

describe('AppComponent forced password change: a failed pre-sync is shown, and the flow continues', () => {
  const rig = (sync: () => Promise<any>) => {
    const c: any = Object.create(AppComponent.prototype);
    c.appConfig = { syncCompatibilityMode: 'improved' };
    c.forcedChangeInProgress = false;
    c.isLoggedIn = true;
    c.isInForm = () => false;
    c.userService = { getCurrentUser: () => 'u' };
    c.improvedCredentialService = {
      getAccountStatus: async () => ({ exists: true, mustChangePassword: true }),
      setForcedPasswordChange: async () => {},
      isForcedPasswordChange: async () => true,
    };
    c.syncingService = { sync };
    c.zone = { run: (fn) => fn() };
    c.router = { navigate: jasmine.createSpy('navigate') };
    return c;
  };
  it('a sync that throws is shown to the user, then the redirect proceeds', async () => {
    const alert = spyOn(window, 'alert');
    const c = rig(async () => { throw broken(); });
    await c.checkForcedPasswordChange();
    expect(alert).toHaveBeenCalled();
    expect(c.router.navigate).toHaveBeenCalled();
  });
  it('a sync that resolves with a push error is shown too', async () => {
    const alert = spyOn(window, 'alert');
    const c = rig(async () => ({ pushError: 'refused' }));
    await c.checkForcedPasswordChange();
    expect(alert).toHaveBeenCalled();
    expect(c.router.navigate).toHaveBeenCalled();
  });
  it('ADMIT: a clean sync shows nothing and redirects', async () => {
    const alert = spyOn(window, 'alert');
    const c = rig(async () => true);
    await c.checkForcedPasswordChange();
    expect(alert).not.toHaveBeenCalled();
    expect(c.router.navigate).toHaveBeenCalled();
  });
});
