import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TangerineFormsService } from './tangerine-forms.service';
import { FilesService } from './files.service';
import { ServerConfigService } from '../../shared/_services/server-config.service';
import { TangyErrorHandler } from '../../shared/_services/tangy-error-handler.service';
import { WindowRef } from '../../core/window-ref.service';

/**
 * Archive, unarchive and copy: client orchestration over two writes (`./forms.json`, `./<formId>/form.html`)
 * via POST /editor/file/save; no endpoint of their own. `filesService` is faked as a per-group filesystem;
 * only the form read goes over HTTP (HttpTestingController).
 */
describe('TangerineFormsService — archive, unarchive and copy', () => {
  let service: TangerineFormsService;
  let httpMock: HttpTestingController;
  let handled: string[];

  /** groupId -> forms.json contents, and groupId -> { filePath: contents } for everything else. */
  let formsJson: { [groupId: string]: any[] };
  let written: Array<{ groupId: string, filePath: string, contents: any, formsListMutation: boolean }>;
  let files: { [key: string]: any };

  const SOURCE = 'group-sunrise';
  const TARGET = 'group-harbour';
  const FORM_ID = 'form-1111';

  const formInfo = (over = {}) => ({
    id: FORM_ID,
    type: 'form',
    title: 'Reading check',
    src: `./assets/${FORM_ID}/form.html`,
    searchSettings: { shouldIndex: true, variablesToIndex: ['name'], primaryTemplate: 'p', secondaryTemplate: 's' },
    customSyncSettings: { enabled: true, push: true, pull: true, excludeIncomplete: true },
    couchdbSyncSettings: { enabled: true, push: true, pull: true, filterByLocation: true },
    ...over
  });

  const filesServiceFake = {
    get: async (groupId: string, filePath: string) => {
      if (filePath === './forms.json') { return JSON.parse(JSON.stringify(formsJson[groupId] || [])); }
      return JSON.parse(JSON.stringify(files[`${groupId}${filePath}`]));
    },
    save: async (groupId: string, filePath: string, fileContents: any, formsListMutation = false) => {
      written.push({ groupId, filePath, contents: fileContents, formsListMutation });
      if (filePath === './forms.json') { formsJson[groupId] = JSON.parse(JSON.stringify(fileContents)); }
      else { files[`${groupId}${filePath}`] = fileContents; }
    },
    delete: async (groupId: string, filePath: string) => { delete files[`${groupId}${filePath}`]; }
  };

  beforeEach(() => {
    formsJson = { [SOURCE]: [formInfo(), formInfo({ id: 'form-2222', title: 'Numeracy' })], [TARGET]: [] };
    files = {};
    written = [];
    handled = [];
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        TangerineFormsService,
        { provide: FilesService, useValue: filesServiceFake },
        { provide: ServerConfigService, useValue: { getServerConfig: async () => ({ enabledModules: [] }) } },
        { provide: TangyErrorHandler, useValue: { handleError: (message: string) => handled.push(message) } },
        { provide: WindowRef, useValue: { nativeWindow: window } }
      ]
    });
    service = TestBed.inject(TangerineFormsService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  const savesOf = (groupId: string, filePath: string) =>
    written.filter(write => write.groupId === groupId && write.filePath === filePath);

  describe('archiveForm', () => {
    it('marks only the named form and leaves the rest of forms.json alone', async () => {
      await service.archiveForm(SOURCE, FORM_ID);
      expect(formsJson[SOURCE].find(form => form.id === FORM_ID).archived).toBe(true);
      expect(formsJson[SOURCE].find(form => form.id === 'form-2222').archived).toBeUndefined();
      expect(formsJson[SOURCE].length).toBe(2);
    });

    it('keeps every other field of the archived form', async () => {
      await service.archiveForm(SOURCE, FORM_ID);
      const archived = formsJson[SOURCE].find(form => form.id === FORM_ID);
      expect(archived.title).toBe('Reading check');
      expect(archived.src).toBe(`./assets/${FORM_ID}/form.html`);
      expect(archived.couchdbSyncSettings.filterByLocation).toBe(true);
    });

    // The group lock only applies when the write says it is restructuring the shared list.
    it('declares the write a forms-list mutation so the server lock applies', async () => {
      await service.archiveForm(SOURCE, FORM_ID);
      expect(savesOf(SOURCE, './forms.json')[0].formsListMutation).toBe(true);
    });

    it('lets a 409 from the lock reach the caller instead of reporting success', async () => {
      spyOn(filesServiceFake, 'save').and.rejectWith({ status: 409 });
      await expectAsync(service.archiveForm(SOURCE, FORM_ID)).toBeRejectedWith({ status: 409 } as any);
      expect(handled).toEqual([]);
    });

    // A failure that is toasted but swallowed let the list screen carry on as if archived.
    it('reports any other failure through the error handler AND rejects', async () => {
      spyOn(filesServiceFake, 'save').and.rejectWith(new Error('disk full'));
      await expectAsync(service.archiveForm(SOURCE, FORM_ID)).toBeRejected();
      expect(handled.length).toBe(1);
    });
  });

  describe('unArchiveForm', () => {
    it('sets archived false rather than removing the key', async () => {
      formsJson[SOURCE] = [formInfo({ archived: true })];
      await service.unArchiveForm(SOURCE, FORM_ID);
      const form = formsJson[SOURCE][0];
      expect('archived' in form).toBe(true);
      expect(form.archived).toBe(false);
    });

    it('is a no-op in effect on a form that was never archived', async () => {
      await service.unArchiveForm(SOURCE, FORM_ID);
      expect(formsJson[SOURCE].find(form => form.id === FORM_ID).archived).toBe(false);
    });

    it('declares the write a forms-list mutation', async () => {
      await service.unArchiveForm(SOURCE, FORM_ID);
      expect(savesOf(SOURCE, './forms.json')[0].formsListMutation).toBe(true);
    });

    it('lets a 409 from the lock reach the caller', async () => {
      spyOn(filesServiceFake, 'save').and.rejectWith({ status: 409 });
      await expectAsync(service.unArchiveForm(SOURCE, FORM_ID)).toBeRejectedWith({ status: 409 } as any);
    });
  });

  // A forms.json entry can carry settings this editor has no screen for -- a Teach form's `repeatable`
  // and `maxRepeats` are set by hand. Every writer here rewrites the whole file, so each must carry
  // every entry through untouched, the one it changes included.
  describe('every forms.json writer keeps settings it does not know about', () => {
    const REPEAT = { repeatable: true, maxRepeats: 3 };
    beforeEach(() => {
      formsJson[SOURCE] = [formInfo(REPEAT), formInfo({ id: 'form-2222', title: 'Numeracy', ...REPEAT })];
    });
    const kept = () => formsJson[SOURCE].map(f => [f.id, f.repeatable, f.maxRepeats]);

    it('archiveForm', async () => {
      await service.archiveForm(SOURCE, FORM_ID);
      expect(kept()).toEqual([[FORM_ID, true, 3], ['form-2222', true, 3]]);
    });

    it('unArchiveForm', async () => {
      await service.unArchiveForm(SOURCE, FORM_ID);
      expect(kept()).toEqual([[FORM_ID, true, 3], ['form-2222', true, 3]]);
    });

    it('setFormListed', async () => {
      await service.setFormListed(SOURCE, FORM_ID, false);
      expect(kept()).toEqual([[FORM_ID, true, 3], ['form-2222', true, 3]]);
    });

    it('deleteForm keeps the others', async () => {
      files[`${SOURCE}./${FORM_ID}/form.html`] = '<tangy-form></tangy-form>';
      await service.deleteForm(SOURCE, FORM_ID);
      expect(kept()).toEqual([['form-2222', true, 3]]);
    });

    for (const id of ['user-profile', 'reports', 'about']) {
      it(`deleteForm refuses ${id}`, async () => {
        formsJson[SOURCE] = [{ id, title: id } as any, ...formsJson[SOURCE]];
        await expectAsync(service.deleteForm(SOURCE, id)).toBeRejected();
        expect(formsJson[SOURCE].map(f => f.id)).toContain(id);
      });
    }

    it('createForm keeps the existing entries', async () => {
      const newId = await service.createForm(SOURCE, 'New');
      expect(kept().slice(0, 2)).toEqual([[FORM_ID, true, 3], ['form-2222', true, 3]]);
      expect(formsJson[SOURCE].map(f => f.id)).toEqual([FORM_ID, 'form-2222', newId]);
    });
  });

  describe('copyForm', () => {
    const CONTENTS = `<tangy-form id="${FORM_ID}" title="Reading check">` +
      '<tangy-form-item id="item_a" title="Item 1"><template><tangy-input name="q1"></tangy-input></template></tangy-form-item>' +
      '</tangy-form>';

    /*
     * Answers the one real HTTP call copyForm makes (reading the source html).
     * Polled, not a fixed number of awaits: the tick count depends on the promise chain and was flaky.
     */
    const flushSourceRead = async (contents = CONTENTS) => {
      const url = `/app/${SOURCE}/./assets/${FORM_ID}/form.html`;
      let requests = httpMock.match(url);
      for (let attempt = 0; attempt < 20 && requests.length === 0; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        requests = httpMock.match(url);
      }
      expect(requests.length).toBe(1);
      expect(requests[0].request.method).toBe('GET');
      requests[0].flush(contents);
    };

    it('writes the copy into the target group and leaves the source untouched', async () => {
      const done = service.copyForm(FORM_ID, SOURCE, TARGET);
      await flushSourceRead();
      await done;

      expect(formsJson[TARGET].length).toBe(1);
      expect(formsJson[SOURCE].length).toBe(2);
      expect(savesOf(SOURCE, './forms.json').length).toBe(0);
    });

    it('gives the copy a new id, in forms.json and in the form html', async () => {
      const done = service.copyForm(FORM_ID, SOURCE, TARGET);
      await flushSourceRead();
      await done;

      const copy = formsJson[TARGET][0];
      expect(copy.id).not.toBe(FORM_ID);
      expect(copy.id.startsWith('form-')).toBe(true);
      expect(copy.src).toBe(`./assets/${copy.id}/form.html`);
      // The root element's id must follow, or the copy answers to the source form's id on a tablet.
      expect(files[`${TARGET}./${copy.id}/form.html`]).toContain(`id="${copy.id}"`);
      expect(files[`${TARGET}./${copy.id}/form.html`]).not.toContain(`id="${FORM_ID}"`);
    });

    it('carries the title and the items across', async () => {
      const done = service.copyForm(FORM_ID, SOURCE, TARGET);
      await flushSourceRead();
      await done;

      const copy = formsJson[TARGET][0];
      expect(copy.title).toBe('Reading check');
      expect(files[`${TARGET}./${copy.id}/form.html`]).toContain('tangy-input');
      expect(files[`${TARGET}./${copy.id}/form.html`]).toContain('item_a');
    });

    /*
     * Pinned: a copy is a new form from the source's title and markup, so search and sync settings take
     * createForm's defaults and are not passed on from the source.
     */
    it('does NOT carry the source form settings across', async () => {
      const done = service.copyForm(FORM_ID, SOURCE, TARGET);
      await flushSourceRead();
      await done;

      const copy = formsJson[TARGET][0];
      expect(copy.searchSettings.shouldIndex).toBe(false);
      expect(copy.searchSettings.variablesToIndex).toEqual([]);
      expect(copy.customSyncSettings.enabled).toBe(false);
      expect(copy.couchdbSyncSettings.filterByLocation).toBe(false);
    });

    it('copies an archived form as a form that is not archived', async () => {
      formsJson[SOURCE] = [formInfo({ archived: true })];
      const done = service.copyForm(FORM_ID, SOURCE, TARGET);
      await flushSourceRead();
      await done;
      expect(formsJson[TARGET][0].archived).toBeUndefined();
    });

    it('declares the target forms.json write a forms-list mutation', async () => {
      const done = service.copyForm(FORM_ID, SOURCE, TARGET);
      await flushSourceRead();
      await done;
      expect(savesOf(TARGET, './forms.json')[0].formsListMutation).toBe(true);
    });

    /*
     * A group's Express app answers an unknown /app/<group>/... path with the editor's index.html
     * rather than a 404, so a source read that misses returns a page of HTML with no <tangy-form>
     * in it. The copy must fail loudly at that point. It must NOT write half a form into the target.
     */
    it('fails rather than writing a form with no tangy-form root', async () => {
      const done = service.copyForm(FORM_ID, SOURCE, TARGET);
      await flushSourceRead('<html><body>Not a form</body></html>');
      await expectAsync(done).toBeRejected();
      expect(formsJson[TARGET]).toEqual([]);
      expect(Object.keys(files).filter(key => key.startsWith(TARGET))).toEqual([]);
    });
  });
});

// Run-5 #13: a cookie GET is never a write on the server, so the editor creates and deletes CSV templates with
// their real verbs (the server no longer answers GET on these).
describe('TangerineFormsService — CSV templates use real verbs', () => {
  let service: TangerineFormsService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        TangerineFormsService,
        { provide: FilesService, useValue: {} },
        { provide: ServerConfigService, useValue: { getServerConfig: async () => ({ enabledModules: [] }) } },
        { provide: TangyErrorHandler, useValue: { handleError: () => {} } },
        { provide: WindowRef, useValue: { nativeWindow: window } }
      ]
    });
    service = TestBed.inject(TangerineFormsService);
    httpMock = TestBed.inject(HttpTestingController);
  });
  afterEach(() => httpMock.verify());

  it('creates with POST', async () => {
    const done = service.createCsvTemplate('g1');
    const req = httpMock.expectOne('/app/g1/csv-templates/create');
    expect(req.request.method).toBe('POST');
    req.flush({ _id: 't1' });
    await done;
  });

  it('deletes with DELETE', async () => {
    const done = service.deleteCsvTemplate('g1', 't1');
    const req = httpMock.expectOne('/app/g1/csv-templates/delete/t1');
    expect(req.request.method).toBe('DELETE');
    req.flush({});
    await done;
  });

  it('reads and lists with GET, updates with POST', async () => {
    const read = service.readCsvTemplate('g1', 't1');
    const r = httpMock.expectOne('/app/g1/csv-templates/read/t1');
    expect(r.request.method).toBe('GET');
    r.flush({});
    const list = service.listCsvTemplates('g1');
    const l = httpMock.expectOne('/app/g1/csv-templates/list');
    expect(l.request.method).toBe('GET');
    l.flush([]);
    const update = service.updateCsvTemplate('g1', <any>{ _id: 't1' });
    const u = httpMock.expectOne('/app/g1/csv-templates/update');
    expect(u.request.method).toBe('POST');
    u.flush({});
    await Promise.all([read, list, update]);
  });
});
