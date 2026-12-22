import { FormListComponent } from 'src/app/case-management/form-list/form-list.component';
import { CaseManagementService } from 'src/app/case-management/_services/case-management.service';
import { NewFormResponseComponent } from 'src/app/core/new-form-response/new-form-response.component';
import { SearchComponent, FORM_TYPES_INFO } from 'src/app/core/search/search.component';
import { ActivityService } from 'src/app/shared/_services/activity.service';
import { isStartableForm, isUnlistedForm } from 'src/app/tangy-forms/form-listing';

// forms.json flags: `listed: false` is never shown (not startable, records in no list);
// `archived: true` cannot be started but its existing records stay listed.
const FORMS = [
  {id: 'visit', title: 'Visit', type: 'form', listed: true},
  {id: 'old-visit', title: 'Old visit', type: 'form', listed: true, archived: true},
  {id: 'integration-digest', title: 'Integration Digest', type: 'form', listed: false, archived: true},
  {id: 'student-log', title: 'Student log', type: 'form', listed: false},
  // A platform form is unlisted WHATEVER forms.json says -- here the worst case, marked listed.
  {id: 'user-profile', title: 'User Profile', type: 'form', listed: true},
  // No `listed` key: an ordinary form, listed and startable everywhere (owner, 2026-10-29).
  {id: 'survey', title: 'Survey', type: 'form'}
].map(form => Object.assign(form, {searchSettings: {shouldIndex: true, primaryTemplate: '', secondaryTemplate: ''}}));

const doc = (formId, complete) => ({
  _id: `${formId}-${complete ? 'done' : 'draft'}`, form: {id: formId}, complete, items: [], tangerineModifiedOn: 1
});
const DOCS = FORMS.reduce((all, form) => all.concat([doc(form.id, true), doc(form.id, false)]), []);

const formsInfoService = <any>{getFormsInfo: () => Promise.resolve(JSON.parse(JSON.stringify(FORMS)))};
const userService = <any>{
  getCurrentUser: () => 'u1',
  getUserDatabase: () => Promise.resolve({
    query: view => Promise.resolve({rows: DOCS
      .filter(d => view === 'tangy-form/responsesCompleted' ? d.complete : !d.complete)
      .map(d => ({doc: JSON.parse(JSON.stringify(d))}))})
  })
};
const ids = rows => rows.map(row => row._id).sort();

describe('form listing: listed:false is never shown, archived is never started', () => {

  describe('the rule itself', () => {
    it('treats every platform form as unlisted even when forms.json says listed: true', () => {
      const platform = ['about', 'user-profile', 'reports', 'class-registration', 'student-registration',
        'form-internal-behaviour', 'attendance', 'scores'];
      for (const id of platform) {
        expect(isUnlistedForm({id, listed: true})).toBe(true);
        expect(isStartableForm({id, listed: true})).toBe(false);
      }
    });

    it('keeps an ordinary form with no listed key listed', () => {
      expect(isUnlistedForm({id: 'survey'})).toBe(false);
    });
  });

  describe('Forms tab (FormListComponent)', () => {
    let component: FormListComponent;
    beforeEach(async () => {
      component = new FormListComponent(formsInfoService, userService);
      await component.getFormList();
    });

    it('offers only forms that are listed and not archived', () => {
      expect(component.formList.map(form => form.id)).toEqual(['visit', 'survey']);
    });

    it('lists drafts of every form except an unlisted one', async () => {
      await component.getDrafts();
      expect(ids(component.drafts)).toEqual(['old-visit-draft', 'survey-draft', 'visit-draft']);
    });

    it('lists completed records of every form except an unlisted one', async () => {
      await component.getCompleted();
      expect(ids(component.completed)).toEqual(['old-visit-done', 'survey-done', 'visit-done']);
    });
  });

  describe('Records screen and visits (CaseManagementService)', () => {
    const service = new CaseManagementService(userService,
      <any>{get: () => ({toPromise: () => Promise.resolve(JSON.parse(JSON.stringify(FORMS)))})},
      <any>{getLocationList: () => Promise.resolve({locations: {}}), getAppConfig: () => Promise.resolve({columnsOnVisitsTab: []})});

    it('leaves records of an unlisted form out of the records screen', async () => {
      expect(ids(await service.getFormRecords()))
        .toEqual(['old-visit-done', 'old-visit-draft', 'survey-done', 'survey-draft', 'visit-done', 'visit-draft']);
    });

    it('leaves records of an unlisted form out of the visits by location', async () => {
      const rows = await service.transformResultSet(DOCS.map(d => ({doc: d})));
      expect(ids(rows)).toEqual(['old-visit-done', 'old-visit-draft', 'survey-done', 'survey-draft', 'visit-done', 'visit-draft']);
    });
  });

  describe('New form picker (NewFormResponseComponent)', () => {
    it('offers a form with no listed key, never an archived or unlisted one', async () => {
      const component = new NewFormResponseComponent(formsInfoService, <any>{getFormTypes: () => []}, <any>{});
      await component.ngOnInit();
      expect(component.formsInfo.map(form => form.id)).toEqual(['visit', 'survey']);
    });
  });

  describe('Search (SearchComponent)', () => {
    it('leaves results of an unlisted form out and keeps an archived form\'s', async () => {
      const searchDocs = FORMS.map(form => ({_id: `${form.id}-hit`, formId: form.id, formType: 'form', variables: {}}));
      const component = new SearchComponent(<any>{search: () => Promise.resolve(searchDocs)}, userService, formsInfoService, <any>{});
      component.formsInfo = <any>JSON.parse(JSON.stringify(FORMS));
      component.formTypesInfo = FORM_TYPES_INFO;
      component.searchResults = <any>{nativeElement: {innerHTML: ''}};
      await component.onSearch('');
      expect(ids(component.searchDocs)).toEqual(['old-visit-hit', 'survey-hit', 'visit-hit']);
    });
  });

  describe('Recent activity (ActivityService)', () => {
    it('never records activity on an unlisted form', async () => {
      let stored = [];
      const service = new ActivityService(userService, formsInfoService,
        <any>{get: () => Promise.resolve([]), set: (key, value) => { stored = value; return Promise.resolve(); }});
      await service.initialize();
      for (const form of FORMS) { await service.saveActivity(doc(form.id, true)); }
      expect([...stored].sort()).toEqual(['old-visit-done', 'survey-done', 'visit-done']);
    });
  });

});
