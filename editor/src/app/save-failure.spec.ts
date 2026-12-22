import { FilesService } from './groups/services/files.service';
import { apkBuildState } from './groups/release-apk/release-apk.component';
import { GroupsService } from './groups/services/groups.service';
import { TangerineFormsService } from './groups/services/tangerine-forms.service';
import { AddUserComponent } from './groups/add-users/add-user.component';
import { UpdateUserRoleComponent } from './core/auth/_components/update-user-role/update-user-role.component';
import { AddUserToAGroupComponent } from './core/auth/_components/add-user-to-a-group/add-user-to-a-group.component';
import { ListUsersComponent } from './groups/list-users/list-users.component';
import { CopyFormComponent } from './groups/copy-form/copy-form.component';
import { GroupFormsComponent } from './groups/group-forms/group-forms.component';
import { GroupFormsSyncComponent } from './groups/group-forms-sync/group-forms-sync.component';
import { GroupDevicePasswordPolicyComponent } from './groups/group-device-password-policy/group-device-password-policy.component';
import { CreateCaseDefinitionComponent } from './groups/case-management-editor/create-case-definition/create-case-definition.component';
import { NgTangyFormEditorComponent } from './ng-tangy-form-editor/ng-tangy-form-editor/ng-tangy-form-editor.component';
import { TextEditorComponent } from './ng-tangy-form-editor/text-editor/text-editor.component';

/**
 * A save or delete that did not land must reach the screen as an error, never a success toast,
 * navigation, closed dialog or reload. Every case has an admit twin. Components are built with
 * Object.create(prototype) because their constructors drag in the whole editor.
 */

const ok = (value: any = {}) => ({ toPromise: async () => value });
const fail = (status?: number) => ({ toPromise: async () => { throw status === undefined ? { name: 'HttpErrorResponse' } : { status }; } });

function handlerSpy() {
  const messages: string[] = [];
  return { messages, handleError: (m: string) => { messages.push(m); } };
}

function make<T>(cls: { prototype: T }, fields: any): any {
  return Object.assign(Object.create(cls.prototype as any), fields);
}

describe('save failures: FilesService', () => {
  for (const status of [400, 403, 413, 500]) {
    it(`save rejects on ${status}`, async () => {
      const handler = handlerSpy();
      const service = new FilesService({} as any, { post: () => fail(status) } as any, handler as any);
      await expectAsync(service.save('g', './forms.json', [])).toBeRejected();
    });
  }
  it('save still rejects on 409 unchanged', async () => {
    const service = new FilesService({} as any, { post: () => fail(409) } as any, handlerSpy() as any);
    await expectAsync(service.save('g', './forms.json', [])).toBeRejectedWith({ status: 409 } as any);
  });
  it('save toasts "Could Not Contact Server." and rejects on a network error', async () => {
    const handler = handlerSpy();
    const service = new FilesService({} as any, { post: () => fail() } as any, handler as any);
    await expectAsync(service.save('g', './forms.json', [])).toBeRejected();
    expect(handler.messages).toEqual(['Could Not Contact Server.']);
  });
  it('save resolves on 200 (admit)', async () => {
    const service = new FilesService({} as any, { post: () => ok() } as any, handlerSpy() as any);
    await expectAsync(service.save('g', './forms.json', [])).toBeResolved();
  });
  it('delete rejects on 500', async () => {
    const service = new FilesService({} as any, { delete: () => fail(500) } as any, handlerSpy() as any);
    await expectAsync(service.delete('g', './f/form.html')).toBeRejected();
  });
  it('delete resolves on 200 (admit)', async () => {
    const service = new FilesService({} as any, { delete: () => ok() } as any, handlerSpy() as any);
    await expectAsync(service.delete('g', './f/form.html')).toBeResolved();
  });
});

describe('save failures: GroupsService', () => {
  const svc = (http: any, handler: any = handlerSpy()) => new GroupsService({} as any, http, handler);

  it('saveFileToGroupDirectory rejects on 500', async () => {
    await expectAsync(svc({ post: () => fail(500) }).saveFileToGroupDirectory('g', {}, './app-config.json')).toBeRejected();
  });
  it('saveFileToGroupDirectory toasts and rejects on a network error', async () => {
    const handler = handlerSpy();
    await expectAsync(svc({ post: () => fail() }, handler).saveFileToGroupDirectory('g', {}, './app-config.json')).toBeRejected();
    expect(handler.messages).toEqual(['Could Not Contact Server.']);
  });
  it('saveFileToGroupDirectory resolves on 200 (admit)', async () => {
    await expectAsync(svc({ post: () => ok() }).saveFileToGroupDirectory('g', {}, './app-config.json')).toBeResolved();
  });
  it('deleteFileFromGroupDirectory rejects on 500', async () => {
    await expectAsync(svc({ delete: () => fail(500) }).deleteFileFromGroupDirectory('g', './x.json')).toBeRejected();
  });
  it('deleteFileFromGroupDirectory resolves on 200 (admit)', async () => {
    await expectAsync(svc({ delete: () => ok() }).deleteFileFromGroupDirectory('g', './x.json')).toBeResolved();
  });
  it('createGroup rejects on 500', async () => {
    await expectAsync(svc({ post: () => fail(500) }).createGroup('New', 'default')).toBeRejected();
  });
  it('createGroup returns the result on 200 (admit)', async () => {
    expect(await svc({ post: () => ok({ _id: 'group-1' }) }).createGroup('New', 'default')).toEqual({ _id: 'group-1' } as any);
  });
  it('addUserToGroup rejects on 403', async () => {
    await expectAsync(svc({ post: () => fail(403) }).addUserToGroup('g', 'u', 'r')).toBeRejected();
  });
  it('addUserToGroup resolves on 200 (admit)', async () => {
    expect(await svc({ post: () => ok({ data: 'ok' }) }).addUserToGroup('g', 'u', 'r')).toEqual({ data: 'ok' } as any);
  });
  it('removeUserFromGroup rejects on 500', async () => {
    await expectAsync(svc({ patch: () => fail(500) }).removeUserFromGroup('g', 'u')).toBeRejected();
  });
  it('removeUserFromGroup resolves on 200 (admit)', async () => {
    await expectAsync(svc({ patch: () => ok() }).removeUserFromGroup('g', 'u')).toBeResolved();
  });

  // The release routes answer HTTP 200 with their own statusCode (release-pwa reads it the same way).
  // A failed survey release script answered { statusCode: 500 } and the screen said "Published".
  const publishHttp = (releaseBody: any) => ({
    post: (url: string) => url.startsWith('/onlineSurvey/publish') ? ok({ body: { uploadKey: 'k' } }) : ok(releaseBody)
  });
  it('publishSurvey rejects when the release answers statusCode 500', async () => {
    await expectAsync(svc(publishHttp({ statusCode: 500, data: {} })).publishSurvey('g', 'f', 'prod', 'App')).toBeRejected();
  });
  it('publishSurvey rejects when the release answers statusCode 400', async () => {
    await expectAsync(svc(publishHttp({ statusCode: 400, data: 'Invalid uploadKey' })).publishSurvey('g', 'f', 'prod', 'App')).toBeRejected();
  });
  it('publishSurvey resolves when the release answers statusCode 200 (admit)', async () => {
    const puts: string[] = [];
    await expectAsync(svc({ ...publishHttp({ statusCode: 200, data: 'ok' }), put: (url: string) => { puts.push(url); return ok(); } })
      .publishSurvey('g', 'f', 'prod', 'App')).toBeResolved();
    expect(puts).toEqual([]);
  });
  // Owner ruling 2026-11-17: a failed survey release is no release and NO LINK. The survey is marked
  // published before the release runs, so a failed release must take that mark back off.
  it('a failed release un-marks the survey so no dead link is listed, and still rejects', async () => {
    const puts: string[] = [];
    await expectAsync(svc({ ...publishHttp({ statusCode: 500, data: {} }), put: (url: string) => { puts.push(url); return ok(); } })
      .publishSurvey('g', 'f', 'prod', 'App')).toBeRejected();
    expect(puts).toEqual(['/onlineSurvey/unpublish/g/f']);
  });
  it('unPublishSurvey rejects when the unrelease answers statusCode 500', async () => {
    await expectAsync(svc({ put: () => ok(), post: () => ok({ statusCode: 500, data: {} }) }).unPublishSurvey('g', 'f')).toBeRejected();
  });
  it('unPublishSurvey resolves when the unrelease answers statusCode 200 (admit)', async () => {
    await expectAsync(svc({ put: () => ok(), post: () => ok({ statusCode: 200, data: 'ok' }) }).unPublishSurvey('g', 'f')).toBeResolved();
  });
});

describe('save failures: user screens', () => {
  const screens: Array<[string, any, any]> = [
    ['AddUserComponent', AddUserComponent, { group: 'g' }],
    ['UpdateUserRoleComponent', UpdateUserRoleComponent, { groupId: 'g' }],
    ['AddUserToAGroupComponent', AddUserToAGroupComponent, { groupId: 'g' }],
  ];
  for (const [name, cls, extra] of screens) {
    it(`${name}: a refused add shows an error, no success toast, no navigation`, async () => {
      const handler = handlerSpy();
      const router = { navigate: jasmine.createSpy('navigate') };
      const c = make(cls, { ...extra, errorHandler: handler, router, groupsService: { addUserToGroup: async () => { throw { status: 500 }; } } });
      await c.addUserToGroup();
      expect(router.navigate).not.toHaveBeenCalled();
      expect(handler.messages).toEqual(['Could not add user to group.']);
    });
    it(`${name}: a landed add toasts success and navigates (admit)`, async () => {
      const handler = handlerSpy();
      const router = { navigate: jasmine.createSpy('navigate') };
      const c = make(cls, { ...extra, errorHandler: handler, router, groupsService: { addUserToGroup: async () => ({}) } });
      await c.addUserToGroup();
      expect(router.navigate).toHaveBeenCalled();
      expect(handler.messages).toEqual(['User Added to Group Successfully']);
    });
  }

  it('ListUsersComponent: a refused remove shows an error and no success toast', async () => {
    const handler = handlerSpy();
    const c = make(ListUsersComponent, { groupId: 'g', errorHandler: handler, appDialog: { confirm: async () => true }, groupsService: { removeUserFromGroup: async () => { throw { status: 500 }; }, getUsersByGroup: async () => [] } });
    await c.removeUserFromGroup('u');
    expect(handler.messages).toEqual(['Could not remove user from group.']);
  });
  it('ListUsersComponent: a landed remove toasts success (admit)', async () => {
    const handler = handlerSpy();
    const c = make(ListUsersComponent, { groupId: 'g', errorHandler: handler, appDialog: { confirm: async () => true }, groupsService: { removeUserFromGroup: async () => ({}), getUsersByGroup: async () => [] } });
    await c.removeUserFromGroup('u');
    expect(handler.messages).toEqual(['User Removed from Group Successfully']);
  });
});

describe('save failures: TangerineFormsService', () => {
  let forms: any[];
  let handler: any;
  const make2 = (save: (groupId, path) => Promise<any>, del: () => Promise<any> = async () => {}) => {
    handler = handlerSpy();
    const files: any = {
      get: async () => JSON.parse(JSON.stringify(forms)),
      save: (groupId, path) => save(groupId, path),
      delete: del
    };
    return new TangerineFormsService({} as any, {} as any, handler, { getServerConfig: async () => ({ enabledModules: [] }) } as any, files);
  };
  beforeEach(() => { forms = [{ id: 'form-1', title: 'A', src: './assets/form-1/form.html' }]; });

  it('createForm: forms.json refused -> rejects, not partial', async () => {
    const service = make2(async () => { throw { status: 500 }; });
    await expectAsync(service.createForm('g', 'New')).toBeRejectedWith({ status: 500 } as any);
  });
  it('createForm: forms.json written, form.html refused -> rejects as a PARTIAL failure', async () => {
    const service = make2(async (_g, path) => { if (path !== './forms.json') { throw { status: 500 }; } });
    let caught: any;
    try { await service.createForm('g', 'New'); } catch (e) { caught = e; }
    expect(caught && caught.partial).toBe(true);
    expect(caught.message).toContain('not saved');
  });
  it('createForm: both writes land -> returns the new id (admit)', async () => {
    const service = make2(async () => {});
    expect(await service.createForm('g', 'New')).toMatch(/^form-/);
  });
  it('deleteForm: forms.json refused -> rejects', async () => {
    const service = make2(async () => { throw { status: 500 }; });
    await expectAsync(service.deleteForm('g', 'form-1')).toBeRejected();
  });
  it('deleteForm: unlisted but form.html delete refused -> rejects as PARTIAL', async () => {
    const service = make2(async () => {}, async () => { throw { status: 500 }; });
    let caught: any;
    try { await service.deleteForm('g', 'form-1'); } catch (e) { caught = e; }
    expect(caught && caught.partial).toBe(true);
  });
  it('deleteForm: both land -> resolves (admit)', async () => {
    await expectAsync(make2(async () => {}).deleteForm('g', 'form-1')).toBeResolved();
  });
  for (const verb of ['archiveForm', 'unArchiveForm']) {
    it(`${verb}: a refused write rejects`, async () => {
      await expectAsync(make2(async () => { throw { status: 500 }; })[verb]('g', 'form-1')).toBeRejected();
    });
    it(`${verb}: a landed write resolves (admit)`, async () => {
      await expectAsync(make2(async () => {})[verb]('g', 'form-1')).toBeResolved();
    });
  }
  it('setFormListed: a refused write toasts and rejects', async () => {
    const service = make2(async () => { throw { status: 500 }; });
    await expectAsync(service.setFormListed('g', 'form-1', false)).toBeRejected();
    expect(handler.messages).toEqual(['Could not change whether this form is listed.']);
  });
  it('setFormListed: a landed write resolves (admit)', async () => {
    await expectAsync(make2(async () => {}).setFormListed('g', 'form-1', false)).toBeResolved();
  });
});

describe('save failures: CopyFormComponent', () => {
  const select = () => ({ nativeElement: { value: 'group-target' } });
  it('a refused copy keeps the dialog open and shows the error', async () => {
    const done = jasmine.createSpyObj('done', ['emit']);
    const c = make(CopyFormComponent, { formId: 'f', sourceGroupId: 's', done, selectElement: select(), tangerineForms: { copyForm: async () => { throw { status: 500 }; } } });
    await c.onSelect();
    expect(done.emit).not.toHaveBeenCalled();
    expect(c.error).toBe('Could not copy the form.');
  });
  it('a landed copy closes the dialog (admit)', async () => {
    const done = jasmine.createSpyObj('done', ['emit']);
    const c = make(CopyFormComponent, { formId: 'f', sourceGroupId: 's', done, selectElement: select(), tangerineForms: { copyForm: async () => {} } });
    await c.onSelect();
    expect(done.emit).toHaveBeenCalled();
    expect(c.error).toBeFalsy();
  });
});

describe('save failures: GroupFormsComponent partial writes', () => {
  const build = (forms: any) => {
    const handler = handlerSpy();
    const router = { navigate: jasmine.createSpy('navigate') };
    const c = make(GroupFormsComponent, { groupId: 'g', errorHandler: handler, router, route: {}, tangerineForms: forms, appDialog: { confirm: async () => true } });
    c.blockedByGroupLock = () => false;
    c.getForms = jasmine.createSpy('getForms').and.resolveTo();
    return { c, handler, router };
  };
  it('addForm: partial failure shows the partial message, reloads the list, does not navigate', async () => {
    const { c, handler, router } = build({ createForm: async () => { throw Object.assign(new Error('PARTIAL MSG'), { partial: true }); } });
    await c.addForm();
    expect(handler.messages).toEqual(['PARTIAL MSG']);
    expect(c.getForms).toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });
  it('addForm: success navigates to the new form (admit)', async () => {
    const { c, handler, router } = build({ createForm: async () => 'form-new' });
    await c.addForm();
    expect(router.navigate).toHaveBeenCalled();
    expect(handler.messages).toEqual([]);
  });
  it('deleteForm: partial failure shows the partial message and reloads the list', async () => {
    const { c, handler } = build({ deleteForm: async () => { throw Object.assign(new Error('PARTIAL DEL'), { partial: true }); } });
    await c.deleteForm('g', 'form-1');
    expect(handler.messages).toEqual(['PARTIAL DEL']);
    expect(c.getForms).toHaveBeenCalled();
  });
});

describe('save failures: CreateCaseDefinitionComponent', () => {
  const build = (save: (n: number) => Promise<any>) => {
    const handler = handlerSpy();
    const caseService = { sendMessage: jasmine.createSpy('sendMessage') };
    let n = 0;
    const groupsService = {
      normalizeInput: (s: string) => s, generateID: () => 'abc123', generateUUID: () => 'uuid',
      getCaseDefinitions: async () => [],
      saveFileToGroupDirectory: () => save(++n)
    };
    const c = make(CreateCaseDefinitionComponent, { groupId: 'g', caseName: 'case', errorHandler: handler, caseService, groupsService, tangerineFormsService: { getFormsInfo: async () => [] } });
    return { c, handler, caseService };
  };
  it('first write refused -> "Could not Save Case.", no success', async () => {
    const { c, handler } = build(async () => { throw { status: 500 }; });
    await c.create();
    expect(handler.messages).toEqual(['Could not Save Case.']);
  });
  it('a later write refused -> says the case was PARTLY saved and reloads the tree', async () => {
    const { c, handler, caseService } = build(async n => { if (n === 3) { throw { status: 500 }; } });
    await c.create();
    expect(handler.messages.length).toBe(1);
    expect(handler.messages[0]).toContain('partly saved');
    expect(caseService.sendMessage).toHaveBeenCalledWith('reloadTree');
  });
  it('all four writes land -> "Case Saved Successfully." (admit)', async () => {
    const { c, handler } = build(async () => {});
    await c.create();
    expect(handler.messages).toEqual(['Case Saved Successfully.']);
  });
});

describe('save failures: GroupFormsSyncComponent', () => {
  const build = (saveFormsInfo: () => Promise<any>) => {
    const handler = handlerSpy();
    const c = make(GroupFormsSyncComponent, {
      groupId: 'g', errorHandler: handler,
      windowRef: { nativeWindow: { location: { origin: 'o', pathname: '/p' } } },
      tangerineForms: { getFormsInfo: async () => [{ id: 'form-1' }], saveFormsInfo }
    });
    return { c, handler };
  };
  it('a refused save shows an error and reloads the lists to what is stored', async () => {
    const { c, handler } = build(async () => { throw { status: 500 }; });
    await c.toggleDownload('form-1');
    expect(handler.messages).toEqual(['Could not save sync setup.']);
    expect(c.forms.length).toBe(1);
  });
  it('a landed save shows no error (admit)', async () => {
    const { c, handler } = build(async () => {});
    await c.toggleDownload('form-1');
    expect(handler.messages).toEqual([]);
  });
});

describe('save failures: GroupDevicePasswordPolicyComponent', () => {
  const build = (http: any) => {
    const stopped: string[] = [];
    const c = make(GroupDevicePasswordPolicyComponent, {
      validationError: '', passwordPolicyCategory: 'no_password', http,
      processMonitor: { start: () => ({ id: 'p' }), stop: (id: string) => stopped.push(id) },
      route: { snapshot: { paramMap: { get: () => 'g' } } }
    });
    return { c, stopped };
  };
  it('a refused save stops the spinner and shows an error', async () => {
    const { c, stopped } = build({ get: () => ok({}), post: () => fail(500) });
    await c.submit();
    expect(stopped).toEqual(['p']);
    expect(c.validationError).toBe('Could not save the password policy.');
    expect(c.statusMessage).toBeFalsy();
  });
  it('a refused app-config read stops the spinner and shows an error', async () => {
    const { c, stopped } = build({ get: () => fail(500), post: () => ok() });
    await c.submit();
    expect(stopped).toEqual(['p']);
    expect(c.validationError).toBe('Could not save the password policy.');
  });
  it('a landed save stops the spinner and says Saved. (admit)', async () => {
    const { c, stopped } = build({ get: () => ok({}), post: () => ok() });
    await c.submit();
    expect(stopped).toEqual(['p']);
    expect(c.validationError).toBe('');
    expect(c.statusMessage).toBe('Saved.');
  });
});

describe('save failures: NgTangyFormEditorComponent autosave', () => {
  const build = (http: any) => make(NgTangyFormEditorComponent, {
    groupId: 'g', lockedBy: '', saveBlocked: false, http, presence: { tabId: 't' },
    containerEl: { querySelector: () => ({ store: { getState: () => ({ form: { id: 'form-1', title: 'T' } }) } }) }
  });
  it('a refused write raises the persistent "not saved" flag', async () => {
    const c = build({ get: () => ok([{ id: 'form-1' }]), post: () => fail(500) });
    await c.saveForm('<tangy-form></tangy-form>');
    expect(c.saveFailed).toBe(true);
  });
  it('a refused forms.json read raises the flag and writes nothing', async () => {
    const post = jasmine.createSpy('post').and.returnValue(ok());
    const c = build({ get: () => fail(500), post });
    await c.saveForm('<tangy-form></tangy-form>');
    expect(c.saveFailed).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });
  it('a landed save clears the flag (admit)', async () => {
    const c = build({ get: () => ok([{ id: 'form-1' }]), post: () => ok() });
    c.saveFailed = true;
    await c.saveForm('<tangy-form></tangy-form>');
    expect(c.saveFailed).toBe(false);
  });
  it('listed toggle: a non-lock failure does not claim a lock and does not flip the value', async () => {
    const c = build({});
    c.formListed = true;
    c.tangerineForms = { setFormListed: async () => { throw { status: 500 }; } };
    await c.onListedChange(true);
    expect(c.saveBlocked).toBe(false);
    expect(c.formListed).toBe(true);
  });
  it('listed toggle: a 409 still shows the lock (unchanged)', async () => {
    const c = build({});
    c.tangerineForms = { setFormListed: async () => { throw { status: 409 }; } };
    await c.onListedChange(true);
    expect(c.saveBlocked).toBe(true);
  });
  it('listed toggle: a landed write flips the value (admit)', async () => {
    const c = build({});
    c.formListed = true;
    c.tangerineForms = { setFormListed: async () => {} };
    await c.onListedChange(true);
    expect(c.formListed).toBe(false);
  });
});

describe('save failures: TextEditorComponent', () => {
  const build = (http: any) => {
    const root = document.createElement('template');
    root.innerHTML = '<tangy-form id="form-1" title="New"></tangy-form>';
    return make(TextEditorComponent, {
      canSave: true, groupName: 'g', formId: 'form-1', http, root, formEl: null, sections: [],
      formTitle: 'New', originalFormTitle: 'Old', load: async () => {}
    });
  };
  it('a refused forms.json read (title changed) does not say Saved.', async () => {
    const c = build({ get: () => fail(500), post: () => ok() });
    await c.save();
    expect(c.statusMessage).not.toBe('Saved.');
    expect(c.statusMessage).toBe('Some changes could not be saved. Please try again.');
    expect(c.originalFormTitle).toBe('Old');
  });
  it('both writes land -> Saved. (admit)', async () => {
    const post = jasmine.createSpy('post').and.returnValue(ok());
    const c = build({ get: () => ok([{ id: 'form-1', title: 'Old' }]), post });
    await c.save();
    expect(post).toHaveBeenCalledTimes(2);
    expect(c.statusMessage).toBe('Saved.');
  });
});

describe('release-apk polling: a FAILED build ends the wait as an error', () => {
  it('a status the build script marked failed is failed, even though it still says processing', () => {
    expect(apkBuildState({ processing: true, failed: true, step: 'APK build FAILED (exit 1)' })).toBe('failed');
  });
  it('ADMIT: processing is building, processing:false is done', () => {
    expect(apkBuildState({ processing: true, step: 'compiling' })).toBe('building');
    expect(apkBuildState({ processing: false, filepath: 'x.apk' })).toBe('done');
  });
  it('no answer yet is still building', () => {
    expect(apkBuildState(undefined)).toBe('building');
  });
});
