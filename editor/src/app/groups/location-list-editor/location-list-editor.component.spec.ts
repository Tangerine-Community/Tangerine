import { Loc } from 'tangy-form/util/loc.js';
import { LocationListEditorComponent } from './location-list-editor.component';

// Unit tests for EDITING location data on the interface: navigating the tree (openPath / breadcrumbs),
// adding a node, and updating a node's data. HttpClient and GroupsService are mocked; getLocationList
// returns a clone of the current in-memory list so the post-save reload reflects the change.
describe('LocationListEditorComponent', () => {
  let component: LocationListEditorComponent;
  let http: any;
  let groupsService: any;

  const fixture = () => ({
    id: 'list-1',
    locationsLevels: ['Region', 'District'],
    metadata: {},
    locations: {
      R1: {
        id: 'R1', level: 'Region', label: 'North', children: {
          D1: { id: 'D1', level: 'District', label: 'Alpha', children: {} }
        }
      }
    }
  });

  beforeEach(() => {
    http = { post: jasmine.createSpy('post').and.returnValue({ toPromise: () => Promise.resolve({}) }) };
    let idn = 0;
    groupsService = {
      // reload returns a fresh clone of whatever the component currently holds
      getLocationList: jasmine.createSpy('getLocationList').and.callFake(async () => JSON.parse(JSON.stringify(component.locationList))),
      generateLocationIDs: jasmine.createSpy('generateLocationIDs').and.callFake(() => `NEW-${++idn}`)
    };
    const route: any = { params: { subscribe: (fn: any) => fn({ groupId: 'group-x' }) } };
    const errorHandler: any = { handleError: jasmine.createSpy('handleError') };
    component = new LocationListEditorComponent(http, route, errorHandler, groupsService);
    component.groupId = 'group-x';
    component.locationList = fixture();
    component.locationsLevels = component.locationList.locationsLevels;
    component.locationsLevelsLength = component.locationsLevels.length;
  });

  describe('openPath', () => {
    it('at the root lists the top-level locations', () => {
      component.openPath([]);
      expect(component.breadcrumbs.length).toBe(1);
      expect(component.locationChildren.map(c => c.id)).toEqual(['R1']);
    });
    it('descends into a node and builds the breadcrumb trail', () => {
      component.openPath(['R1']);
      expect(component.currentLocation.id).toBe('R1');
      expect(component.breadcrumbs.map(b => b.id)).toEqual(['root', 'R1']);
      expect(component.locationChildren.map(c => c.id)).toEqual(['D1']);
    });
  });

  describe('addItem', () => {
    it('adds a node at the root and persists it', async () => {
      component.openPath([]); // breadcrumbs length 1 -> root add path
      component.form = { label: 'South', id: '' };
      await component.addItem({ id: 'root' });

      expect(groupsService.generateLocationIDs).toHaveBeenCalled();
      expect(http.post).toHaveBeenCalled();
      const savePayload = http.post.calls.mostRecent().args[1];
      const saved = JSON.parse(savePayload.fileContents);
      const added = Object.values(saved.locations).find((l: any) => l.label === 'South');
      expect(added).toBeTruthy();
      // form is cleared and the add form hidden after success
      expect(component.form).toEqual({ label: '', id: '' });
      expect(component.showLocationForm).toBe(false);
    });
  });

  describe('editItem', () => {
    it('updates a node label via flatten/merge/unflatten and persists it', async () => {
      component.form = { id: 'D1', label: 'Alpha Renamed' };
      await component.editItem();

      const savePayload = http.post.calls.mostRecent().args[1];
      const saved = JSON.parse(savePayload.fileContents);
      const d1 = Loc.flatten(saved).locations.find((l: any) => l.id === 'D1');
      expect(d1.label).toBe('Alpha Renamed');
      expect(component.isItemMarkedForUpdate).toBe(false);
      expect(component.showLocationForm).toBe(false);
    });
  });
});
