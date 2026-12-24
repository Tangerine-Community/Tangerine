// app.module FIRST: the UserService import cycle, same as syncing-transport-choice.spec.ts.
import './app.module';
import { AppComponent } from './app.component';
import { CanDeactivateForm } from './tangy-forms/tangy-forms-routing.module';

/** Kiosk mode is left with quick taps (#3296). */
describe('AppComponent: leaving kiosk mode', () => {
  let app: any;
  let exits: number;
  const tap = (times: number) => { for (let i = 0; i < times; i++) { app.clicked(); } };

  beforeEach(() => {
    jasmine.clock().install();
    exits = 0;
    app = Object.create(AppComponent.prototype);
    app.appConfig = { kioskMode: true, exitClicks: 5 };
    app.kioskModeEnabled = true;
    app.numberOfClicks = 0;
    app.window = { document: { body: { dispatchEvent: (event: Event) => { if (event.type === 'exit-fullscreen') { exits++; } } } } };
  });
  afterEach(() => jasmine.clock().uninstall());

  it('leaves after the number of taps set for the group, not before', () => {
    tap(4);
    expect(exits).toBe(0);
    tap(1);
    expect(exits).toBe(1);
  });

  it('does not count slow taps together', () => {
    tap(4);
    jasmine.clock().tick(2001);
    tap(4);
    expect(exits).toBe(0);
  });

  it('ignores taps when kiosk mode is not active', () => {
    app.kioskModeEnabled = false;
    tap(10);
    expect(exits).toBe(0);
  });
});

/** The Home / Sync / Reports bar follows kiosk mode at once, without opening another page (#3296). */
describe('AppComponent: bottom bar', () => {
  let app: any;
  beforeEach(() => {
    app = Object.create(AppComponent.prototype);
    Object.assign(app, { isLoggedIn: true, kioskModeEnabled: false, currentUrl: '/forms-list',
      bottomNavHiddenPrefixes: ['/tangy-forms', '/login', '/register', '/update'] });
  });

  it('hides when kiosk mode starts and returns when it ends, on the same page', () => {
    expect(app.showBottomNav).toBe(true);
    app.kioskModeEnabled = true;
    expect(app.showBottomNav).toBe(false);
    app.kioskModeEnabled = false;
    expect(app.showBottomNav).toBe(true);
  });

  it('stays hidden on a form and when nobody is logged in', () => {
    app.currentUrl = '/tangy-forms/new/form-1';
    expect(app.showBottomNav).toBe(false);
    app.currentUrl = '/forms-list';
    app.isLoggedIn = false;
    expect(app.showBottomNav).toBe(false);
  });
});

/** Fullscreen started by a form ends when the user leaves the form, with the Back key too (#3296). */
describe('AppComponent: leaving a fullscreen form', () => {
  let app: any;
  beforeEach(() => {
    app = Object.create(AppComponent.prototype);
    Object.assign(app, { isLoggedIn: true, kioskModeEnabled: false, currentUrl: '/tangy-forms/new/form-1',
      bottomNavHiddenPrefixes: ['/tangy-forms', '/login', '/register', '/update'] });
    spyOn(app, 'checkDailyLogin');
  });

  for (const [name, form] of [['form', '/tangy-forms/new/form-1'], ['case event form', '/case/event/form/c/e/f']]) {
    it(`brings back the top bar after a ${name}`, () => {
      app.currentUrl = form;
      app.onEnterFullscreen();
      expect(app.kioskModeEnabled).toBe(true);
      app.onRouteChanged('/forms-list');
      expect(app.kioskModeEnabled).toBe(false);
      expect(app.showBottomNav).toBe(true);
    });
  }

  it('stays fullscreen while the same form changes its address', () => {
    app.onEnterFullscreen();
    app.onRouteChanged('/tangy-forms/resume/response-1');
    expect(app.kioskModeEnabled).toBe(true);
  });

  it('keeps the kiosk mode the user started before the form', () => {
    app.kioskModeEnabled = true;
    app.onEnterFullscreen();
    app.onRouteChanged('/forms-list');
    expect(app.kioskModeEnabled).toBe(true);
  });

  it('keeps a kiosk mode started after an earlier fullscreen form', () => {
    app.onEnterFullscreen();
    app.onExitFullscreen();
    app.kioskModeEnabled = true;
    app.onRouteChanged('/forms-list');
    expect(app.kioskModeEnabled).toBe(true);
  });
});

/** The Back key asks once, then goes to the previous page or stays on the form (#3297). */
describe('CanDeactivateForm', () => {
  const leave = (form: { dirty: boolean, complete: boolean }, answer: boolean, forceCompleteForms = false, url = '/forms-list') => {
    const guard = new CanDeactivateForm();
    guard.window = { T: { appConfig: { config: { forceCompleteForms } } } };
    const asked = spyOn(window, 'confirm').and.returnValue(answer);
    const told = spyOn(window, 'alert');
    const left = guard.canDeactivate({ isDirty: () => form.dirty, isComplete: () => form.complete } as any, null, null, { url } as any);
    return { left, asked: asked.calls.count(), told: told.calls.count() };
  };

  it('leaves an unfinished form after OK', () => {
    expect(leave({ dirty: false, complete: false }, true)).toEqual({ left: true, asked: 1, told: 0 });
  });

  it('stays on an unfinished form after Cancel', () => {
    expect(leave({ dirty: false, complete: false }, false)).toEqual({ left: false, asked: 1, told: 0 });
  });

  it('asks about unsaved data only when there is some', () => {
    leave({ dirty: true, complete: false }, true);
    expect(window.confirm).toHaveBeenCalledOnceWith(jasmine.stringMatching('unsaved data'));
  });

  it('leaves a complete form without asking', () => {
    expect(leave({ dirty: false, complete: true }, false)).toEqual({ left: true, asked: 0, told: 0 });
  });

  it('keeps the user on the form when the group requires complete forms, except to log out', () => {
    expect(leave({ dirty: false, complete: false }, true, true)).toEqual({ left: false, asked: 0, told: 1 });
  });

  it('lets the user log out when the group requires complete forms', () => {
    expect(leave({ dirty: false, complete: false }, true, true, '/login')).toEqual({ left: true, asked: 0, told: 0 });
  });
});
