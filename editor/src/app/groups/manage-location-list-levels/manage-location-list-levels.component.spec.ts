import { ManageLocationListLevelsComponent } from './manage-location-list-levels.component';

// Unit tests for addLocationLevel: sanitize label, refuse duplicate, insert after the parent level,
// then persist the list and redeclare the per-level index. HttpClient is mocked.
describe('ManageLocationListLevelsComponent', () => {
  let component: ManageLocationListLevelsComponent;
  let http: any;
  let route: any;
  let errorHandler: any;
  let groupsService: any;

  const baseData = () => ({
    id: 'list-1',
    name: 'My List',
    locationsLevels: ['Region', 'District'],
    locations: {}
  });

  beforeEach(() => {
    http = { post: jasmine.createSpy('post').and.returnValue({ toPromise: () => Promise.resolve({}) }) };
    route = { params: { subscribe: (fn: any) => fn({ groupId: 'group-x' }) } };
    errorHandler = { handleError: jasmine.createSpy('handleError') };
    groupsService = { getLocationList: jasmine.createSpy('getLocationList').and.callFake(async () => baseData()) };
    component = new ManageLocationListLevelsComponent(http, route, errorHandler, groupsService);
    component.groupId = 'group-x';
  });

  it('loads levels on init', async () => {
    await component.ngOnInit();
    expect(component.locationsLevels).toEqual(['Region', 'District']);
  });

  // The post-add reload (loadLocationLevels) asynchronously replaces locationListData, so assert on the
  // fileContents actually POSTed to /editor/file/save — the deterministic record of what was saved.
  const savedLevels = () => {
    const call = http.post.calls.all().find((c: any) => c.args[0] === '/editor/file/save');
    return JSON.parse(call.args[1].fileContents).locationsLevels;
  };

  it('inserts the new level immediately after the chosen parent level', async () => {
    component.locationListData = baseData();
    component.parentLevel = 'Region';
    component.locationLabel = 'Ward';
    await component.addLocationLevel();
    expect(savedLevels()).toEqual(['Region', 'Ward', 'District']);
  });

  it('sanitizes non-word characters in the label to underscores', async () => {
    component.locationListData = baseData();
    component.parentLevel = 'District';
    component.locationLabel = 'Sub Ward #2';
    await component.addLocationLevel();
    expect(savedLevels()).toContain('Sub_Ward_2');
  });

  it('refuses a duplicate level and does not save', async () => {
    component.locationListData = baseData();
    component.parentLevel = 'Region';
    component.locationLabel = 'District'; // already exists
    await component.addLocationLevel();
    expect(errorHandler.handleError).toHaveBeenCalledWith('Level with same name found');
    expect(http.post).not.toHaveBeenCalled();
  });

  it('saves the file and declares the per-level response index', async () => {
    component.locationListData = baseData();
    component.parentLevel = 'Region';
    component.locationLabel = 'Ward';
    await component.addLocationLevel();

    const urls = http.post.calls.all().map((c: any) => c.args[0]);
    expect(urls).toContain('/editor/file/save');
    expect(urls).toContain('/group-responses/index/group-x');

    const savePayload = http.post.calls.all().find((c: any) => c.args[0] === '/editor/file/save').args[1];
    expect(savePayload.groupId).toBe('group-x');
    expect(JSON.parse(savePayload.fileContents).locationsLevels).toContain('Ward');

    const indexPayload = http.post.calls.all().find((c: any) => c.args[0] === '/group-responses/index/group-x').args[1];
    expect(indexPayload.index.fields).toContain('location.Ward');

    // form fields reset after a successful add
    expect(component.locationLabel).toBe('');
    expect(component.parentLevel).toBe('');
  });
});
