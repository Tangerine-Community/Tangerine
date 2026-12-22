import { Subject } from 'rxjs';
import { AppComponent } from './app.component';

/** Opening a group page: the session must cover the group before its app-config.json is read. */
describe('AppComponent start on a group page', () => {
  const original = window.location.pathname + window.location.search + window.location.hash;
  let calls: string[];
  let stopped: string[];

  const start = (getAppConfig: () => Promise<any>) => {
    const component = Object.create(AppComponent.prototype);
    Object.assign(component, {
      snav: {},
      dialog: { closeAll() {} },
      authenticationService: {
        currentUserLoggedIn$: new Subject(),
        getUserGroupPermissionsByGroupName: async (id: string) => { calls.push(`access ${id}`); return true; }
      },
      appConfigService: { getAppConfig: (id: string) => { calls.push(`config ${id}`); return getAppConfig(); } },
      processMonitorService: { change: new Subject(), processes: [], start: () => ({ id: 'init' }), stop: (id: string) => stopped.push(id) }
    });
    return component.ngOnInit();
  };

  beforeEach(() => {
    calls = [];
    stopped = [];
    window.history.replaceState(null, '', '/app/group-1/index.html');
  });
  afterEach(() => window.history.replaceState(null, '', original));

  it('renews group access first, then reads the config and closes "App starting..."', async () => {
    await start(async () => ({}));
    expect(calls).toEqual(['access group-1', 'config group-1']);
    expect(stopped).toEqual(['init']);
  });

  it('closes "App starting..." when the config is refused', async () => {
    await expectAsync(start(async () => { throw { status: 403 }; })).toBeRejected();
    expect(stopped).toEqual(['init']);
  });
});
