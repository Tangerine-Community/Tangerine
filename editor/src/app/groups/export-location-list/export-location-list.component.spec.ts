import * as XLSX from 'xlsx';
import { ExportLocationListComponent } from './export-location-list.component';

// Location-list export tests: `unwrap` flattens the location tree to one row per leaf without
// bleeding keys between sibling branches; GroupsService and the xlsx/DOM sinks are mocked.
describe('ExportLocationListComponent', () => {
  let component: ExportLocationListComponent;
  let groupService: any;
  let route: any;

  const listFixture = {
    id: 'list-1',
    locationsLevels: ['Region', 'District'],
    locations: {
      R1: {
        id: 'R1', level: 'Region', label: 'North', population: 100,
        children: {
          D1: { id: 'D1', level: 'District', label: 'Alpha', children: {} },
          D2: { id: 'D2', level: 'District', label: 'Beta', children: {} }
        }
      }
    }
  };

  beforeEach(() => {
    groupService = { getLocationList: jasmine.createSpy('getLocationList').and.resolveTo(listFixture) };
    route = { snapshot: { paramMap: { get: () => 'group-x' } } };
    component = new ExportLocationListComponent(groupService, route);
  });

  it('reads groupId from the route on init', async () => {
    await component.ngOnInit();
    expect(component.groupId).toBe('group-x');
  });

  describe('unwrap', () => {
    it('emits one row per leaf, carrying ancestor id and label plus metadata', () => {
      component.unwrap(listFixture.locations.R1);
      expect(component.locationEntries.length).toBe(2);
      const alpha = component.locationEntries.find(r => r.District_id === 'D1');
      expect(alpha).toEqual(jasmine.objectContaining({
        Region_id: 'R1', Region: 'North', population: 100, District_id: 'D1', District: 'Alpha'
      }));
    });

    it('keeps sibling branches independent — no key bleed', () => {
      component.unwrap(listFixture.locations.R1);
      const beta = component.locationEntries.find(r => r.District_id === 'D2');
      // Beta must not carry Alpha's id/label.
      expect(beta.District).toBe('Beta');
      expect(beta.District_id).toBe('D2');
    });

    it('does not leak core structural keys (children/parent) into a row', () => {
      component.unwrap(listFixture.locations.R1);
      const row = component.locationEntries[0];
      expect(row.children).toBeUndefined();
      expect(row.parent).toBeUndefined();
    });

    it('handles a ragged tree without stray undefined cells', () => {
      // A region with a direct leaf child at a shallower depth than its sibling subtree.
      const ragged = {
        id: 'R1', level: 'Region', label: 'North',
        children: {
          Dleaf: { id: 'Dleaf', level: 'District', label: 'Solo', children: {} }
        }
      };
      component.unwrap(ragged);
      expect(component.locationEntries.length).toBe(1);
      const values = Object.values(component.locationEntries[0]);
      expect(values.every(v => v !== undefined)).toBe(true);
    });
  });

  describe('exportAsCSV', () => {
    it('loads the list and flattens it into the rows handed to the sheet builder', async () => {
      // XLSX.writeFile is a read-only ESM export and would trigger a real browser download, so intercept
      // at json_to_sheet: capture the rows it is asked to serialize, then stop before the write.
      let captured: any;
      spyOn(XLSX.utils, 'json_to_sheet').and.callFake((rows: any) => { captured = rows; throw new Error('stop-before-write'); });
      component.groupId = 'group-x';
      await component.exportAsCSV().catch(() => {});
      expect(groupService.getLocationList).toHaveBeenCalledWith('group-x', component.locationListFileName);
      expect(captured.length).toBe(2); // one row per leaf district
      expect(captured[0]).toEqual(jasmine.objectContaining({ Region: 'North' }));
    });
  });

  describe('exportAsJSON', () => {
    it('offers a download anchor named for the list id', async () => {
      const anchor = document.createElement('a');
      const clickSpy = spyOn(anchor, 'click').and.stub();
      spyOn(document, 'createElement').and.returnValue(anchor);
      component.groupId = 'group-x';
      await component.exportAsJSON();
      expect(clickSpy).toHaveBeenCalled();
      expect(anchor.getAttribute('download')).toBe('group-x-location-list-list-1.json');
      expect(component.isExportingJSON).toBe(false);
    });
  });
});
