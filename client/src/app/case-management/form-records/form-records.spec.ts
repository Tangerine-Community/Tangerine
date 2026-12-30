// app.module FIRST: the UserService import cycle, same as syncing-transport-choice.spec.ts.
import '../../app.module';
import { CaseManagementService } from '../_services/case-management.service';
import { FormRecordsComponent } from './form-records.component';

const DAY = 86400000;
const school = (id: string, label: string) => ({ id, label, children: {} });
const MAIN_LIST = {
  locationsLevels: ['district', 'school'],
  locations: {
    d1: { id: 'd1', label: 'District 1', children: { s1: school('s1', 'School 1 renamed'), s3: school('s3', 'Same name') } },
    d2: { id: 'd2', label: 'District 2', children: { s2: school('s2', 'School 2'), s4: school('s4', 'Same name') } }
  }
};
const CLINIC_LIST = {
  locationsLevels: ['district', 'clinic'],
  locations: { d1: { id: 'd1', label: 'Health district 1', children: { s1: school('s1', 'Clinic 1') } } }
};

/** The Incomplete and Complete Forms screen: the names, groups, counts and progress it shows. */
describe('Form records screen', () => {
  const answer = (district: string, id: string, label?: string) => [
    { level: 'district', value: district, label: district ? `Saved ${district}` : '' },
    { level: 'school', value: id, ...label === undefined ? {} : { label } }
  ];
  const response = (_id: string, value: any[], options: any = {}) => ({
    _id, complete: options.complete !== false, collection: 'TangyFormResponse', form: { id: 'visit' },
    tangerineModifiedOn: Date.now() - (options.daysAgo || 0) * DAY,
    items: options.items || [{ inputs: [{ tagName: 'TANGY-LOCATION', name: 'place', value, ...options.input }] }]
  });

  let requested: string[];
  const screen = async (docs: any[], status: 'complete' | 'pending' = 'complete') => {
    requested = [];
    const files = { './assets/forms.json': [{ id: 'visit', title: 'Visit' }], './assets/locations/clinics.json': CLINIC_LIST };
    const db = {
      query: async (view: string) => ({
        rows: docs.filter(doc => doc.complete === (view === 'tangy-form/responsesCompleted')).map(doc => ({ id: doc._id, doc }))
      })
    };
    const http = { get: (url: string) => {
      requested.push(url);
      return { toPromise: () => files[url] ? Promise.resolve(files[url]) : Promise.reject(new Error('404')) };
    } };
    const service = new CaseManagementService({ getUserDatabase: async () => db } as any, http as any,
      { getLocationList: async () => MAIN_LIST } as any);
    const component = new FormRecordsComponent(service, { snapshot: { queryParamMap: { get: () => status } } } as any);
    await component.ngOnInit();
    return component;
  };
  const names = (component: FormRecordsComponent) => component.filtered.map(record => record.locationLabel);
  const groups = (component: FormRecordsComponent) => component.groups
    .map(group => `${group.location}: ${group.records.map(record => record._id).sort().join(',')}`);

  describe('location names', () => {
    it('shows the name in the location list, not the older saved name', async () => {
      expect(names(await screen([response('a', answer('d1', 's1', 'School 1'))]))).toEqual(['School 1 renamed']);
    });

    it('shows the saved name of a removed school', async () => {
      expect(names(await screen([response('a', answer('d1', 'gone', 'Old school'))]))).toEqual(['Old school']);
    });

    it('shows the ID of a removed school only when no name was saved', async () => {
      expect(names(await screen([response('a', answer('d1', 'gone'))]))).toEqual(['gone']);
    });

    it('finds a moved school with no saved name', async () => {
      expect(names(await screen([response('a', answer('d1', 's2'))]))).toEqual(['School 2']);
    });

    it('uses the location list the question is linked to', async () => {
      const clinics = { input: { locationSrc: './assets/locations/clinics.json' } };
      const component = await screen([
        response('clinic', answer('d1', 's1', 'Saved clinic'), clinics),
        response('clinic-2', answer('d1', 's1', 'Saved clinic'), clinics),
        response('school', answer('d1', 's1', 'School 1'), { input: { locationSrc: './assets/location-list.json' } })
      ]);
      expect(names(component).sort()).toEqual(['Clinic 1', 'Clinic 1', 'School 1 renamed']);
      expect(requested.filter(url => url.includes('clinics'))).toEqual(['./assets/locations/clinics.json']);
    });

    it('shows the saved name when the linked list is no longer there', async () => {
      const component = await screen([response('a', answer('d1', 's1', 'Saved'), { input: { locationSrc: './assets/locations/gone.json' } })]);
      expect(names(component)).toEqual(['Saved']);
    });

    it('reads a linked list only from the app\'s own files', async () => {
      await screen([response('a', answer('d1', 's1', 'Saved'), { input: { locationSrc: 'https://example.org/x/clinics.json' } })]);
      expect(requested.filter(url => url.includes('clinics'))).toEqual(['./assets/locations/clinics.json']);
    });
  });

  describe('groups', () => {
    it('keeps two schools with the same name apart and shows their district', async () => {
      expect(groups(await screen([response('a', answer('d1', 's3')), response('b', answer('d2', 's4')), response('c', answer('d2', 's4'))])))
        .toEqual(['Same name (District 1): a', 'Same name (District 2): b,c']);
    });

    it('does not show the district when the name is used once', async () => {
      expect(groups(await screen([response('a', answer('d1', 's3'))]))).toEqual(['Same name: a']);
    });

    it('keeps the forms of a moved school in one group', async () => {
      expect(groups(await screen([response('before', answer('d1', 's2', 'School 2')), response('after', answer('d2', 's2', 'School 2'))])))
        .toEqual(['School 2: after,before']);
    });

    it('groups a form under the lowest level that was answered', async () => {
      expect(groups(await screen([response('a', answer('d1', '', '')), response('b', answer('', '', '')), response('c', [])])))
        .toEqual(['District 1: a', 'No location: b,c']);
    });
  });

  describe('counts', () => {
    const docs = [
      response('c1', []), response('c45', [], { daysAgo: 45 }), response('c75', [], { daysAgo: 75 }), response('c100', [], { daysAgo: 100 }),
      response('p1', [], { complete: false }), response('p45', [], { complete: false, daysAgo: 45 })
    ];

    for (const [days, complete, pending] of [[30, 1, 1], [60, 2, 2], [90, 3, 2]]) {
      it(`match the lists for ${days} days`, async () => {
        const component = await screen(docs);
        component.rangeDays = days;
        expect([component.completeCount, component.pendingCount]).toEqual([complete, pending]);
        component.status = 'complete';
        expect(component.filtered.length).toBe(component.completeCount);
        expect(component.groups.reduce((sum, group) => sum + group.records.length, 0)).toBe(component.completeCount);
        component.status = 'pending';
        expect(component.filtered.length).toBe(component.pendingCount);
      });
    }
  });

  describe('progress', () => {
    const progress = async (items: any[]) => (await screen([response('a', [], { complete: false, items })], 'pending')).filtered[0].progress;
    const filled = [{ name: 'x', value: '1' }];

    // As tangy-form saves a form shown one section at a time: every section but the open one is hidden.
    const sections = (total: number, open: number, turnedOff: number[] = []) => Array.from({ length: total }, (_, index) =>
      ({ open: index === open, hidden: index !== open, disabled: turnedOff.includes(index), inputs: index < open ? filled : [] }));

    it('is the share of sections before the open one, never 100% on the last section', async () => {
      expect(await progress(sections(4, 0))).toBe(0);
      expect(await progress(sections(4, 2))).toBe(50);
      expect(await progress(sections(4, 3))).toBe(75);
    });

    it('leaves out sections turned off by skip logic', async () => {
      expect(await progress(sections(4, 3, [1, 2]))).toBe(50);
    });

    it('stays under 100% for a one-section form with every question answered but not submitted', async () => {
      expect(await progress([{ open: true, inputs: filled }])).toBe(99);
    });
  });
});
