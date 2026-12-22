import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ActivatedRoute } from '@angular/router';

import { FeedbackService } from './feedback.service';

describe('FeedbackService', () => {

  let service: FeedbackService;
  let http: HttpTestingController;

  const GROUP = 'group-1';
  const FORM = 'form-observation';
  const FILE_URL = `/editor/${GROUP}/content/feedback-${FORM}.json`;

  // FeedbackService is @Injectable() and provided by the editor module, not providedIn:'root',
  // so the testing module has to supply it and its HttpClient.
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        FeedbackService,
        provideHttpClient(),
        provideHttpClientTesting(),
        {provide: ActivatedRoute, useValue: {snapshot: {paramMap: new Map()}}}
      ]
    });
    service = TestBed.inject(FeedbackService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /**
   * Answer the file read, then hand back what the service posted to /editor/file/save.
   * `settle()` lets the service's awaits run so the next request is issued.
   */
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  async function respondAndCaptureSave(fileContents:any) {
    http.expectOne(FILE_URL).flush(fileContents);
    await settle();
    const save = http.expectOne('/editor/file/save');
    const written = JSON.parse(save.request.body.fileContents);
    save.flush({});
    await settle();
    // saveItems then checks forms.json for a stale pre-split copy of the items.
    http.expectOne(`/editor/${GROUP}/content/forms.json`).flush([{id: FORM}]);
    await settle();
    return written;
  }

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('reading a file', () => {

    it('reads items, rules and limits', async () => {
      const promise = service.getFile(GROUP, FORM);
      http.expectOne(FILE_URL).flush({
        formId: FORM,
        rules: {regression: true},
        limits: {total: 3},
        items: [{id: 'a'}]
      });
      const file = await promise;
      expect(file.items.length).toBe(1);
      expect(file.rules).toEqual({regression: true});
      expect(file.limits).toEqual({total: 3});
    });

    // The oldest files are a bare array with nowhere to put settings, and every Teach file has
    // no settings at all. Neither may read as undefined into the caller.
    it('gives empty settings for a bare-array file', async () => {
      const promise = service.getFile(GROUP, FORM);
      http.expectOne(FILE_URL).flush([{id: 'a'}]);
      const file = await promise;
      expect(file.items.length).toBe(1);
      expect(file.rules).toEqual({});
      expect(file.limits).toEqual({});
    });

  });

  describe('writing', () => {

    // The bug this exists to catch: an item save re-writes the whole file, so settings that are
    // not carried forward are silently destroyed by editing any message.
    it('preserves rules and limits when an item is saved', async () => {
      const promise = service.update(GROUP, FORM, <any>{id: 'a', message: 'edited'});
      const written = await respondAndCaptureSave({
        formId: FORM,
        rules: {regression: true},
        limits: {total: 3, praise: 1},
        items: [{id: 'a', message: 'original'}]
      });
      await promise;
      expect(written.rules).toEqual({regression: true});
      expect(written.limits).toEqual({total: 3, praise: 1});
      expect(written.items.length).toBe(1);
      expect(written.items[0].message).toBe('edited');
    });

    it('preserves rules and limits when an item is deleted', async () => {
      const promise = service.delete(GROUP, FORM, 'a');
      const written = await respondAndCaptureSave({
        formId: FORM,
        rules: {unresolved: true},
        limits: {total: 2},
        items: [{id: 'a'}, {id: 'b'}]
      });
      await promise;
      expect(written.rules).toEqual({unresolved: true});
      expect(written.items.map(i => i.id)).toEqual(['b']);
    });

    it('leaves the items alone when only settings are saved', async () => {
      const promise = service.saveSettings(GROUP, FORM, {regression: true}, {total: 3});
      const written = await respondAndCaptureSave({
        formId: FORM,
        items: [{id: 'a'}, {id: 'b'}]
      });
      await promise;
      expect(written.items.map(i => i.id)).toEqual(['a', 'b']);
      expect(written.rules).toEqual({regression: true});
      expect(written.limits).toEqual({total: 3});
    });

    // A coach file's numbered `topics` and its `trendWindow` have no editor screen, so every save
    // has to carry them forward or one message edit loses the topic order on every device.
    it('preserves topics and trendWindow when an item is saved', async () => {
      const topics = [{topic: '1. Assessment', formItems: ['Assessing learners']}];
      const promise = service.update(GROUP, FORM, <any>{id: 'a', message: 'edited'});
      const written = await respondAndCaptureSave({formId: FORM, topics, trendWindow: 4, items: [{id: 'a'}]});
      await promise;
      expect(written.topics).toEqual(topics);
      expect(written.trendWindow).toBe(4);
    });

    it('preserves topics when only settings are saved', async () => {
      const topics = [{topic: '1. Assessment', formItems: ['Assessing learners']}];
      const promise = service.saveSettings(GROUP, FORM, {}, {total: 3});
      const written = await respondAndCaptureSave({formId: FORM, topics, items: [{id: 'a'}]});
      await promise;
      expect(written.topics).toEqual(topics);
      expect(written.limits).toEqual({total: 3});
    });

    // Every Teach file would otherwise gain two empty keys the client has to ignore forever.
    it('writes no settings keys for a form that has none', async () => {
      const promise = service.update(GROUP, FORM, <any>{id: 'a'});
      const written = await respondAndCaptureSave({formId: FORM, items: []});
      await promise;
      expect('rules' in written).toBe(false);
      expect('limits' in written).toBe(false);
    });

  });

  /**
   * The form's message boxes follow the "Messages in total" setting. Written through the same
   * /editor/file/save the Text Editor tab uses, and only when the count actually changes, so a
   * settings save that changes nothing about the total does not rewrite the form.
   */
  describe('fitting the summary boxes', () => {

    const FORM_URL = `/editor/${GROUP}/content/${FORM}/form.html`;
    const box = n => `<tangy-box name="feedback_${n}_slot"><tangy-input name="feedback_${n}_topic"></tangy-input></tangy-box>`;
    const html = n => `<tangy-form id="${FORM}"><tangy-form-item id="feedback" summary on-open="window.coach.buildSummary()"><template>${
      Array.from({length: n}, (_, i) => box(i + 1)).join('\n')}</template></tangy-form-item></tangy-form>`;

    it('writes the form with one box per message', async () => {
      const promise = service.fitSummarySlots(GROUP, FORM, 4);
      http.expectOne(FORM_URL).flush(html(3));
      await settle();
      const save = http.expectOne('/editor/file/save');
      expect(save.request.body.groupId).toBe(GROUP);
      expect(save.request.body.filePath).toBe(`./${FORM}/form.html`);
      expect(save.request.body.fileContents).toContain('name="feedback_4_slot"');
      save.flush({});
      expect(await promise).toBe(true);
    });

    it('writes nothing when the form already holds that many', async () => {
      const promise = service.fitSummarySlots(GROUP, FORM, 3);
      http.expectOne(FORM_URL).flush(html(3));
      expect(await promise).toBe(false);
      http.expectNone('/editor/file/save');
    });

  });

});
