import { TestBed, ComponentFixture } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ModulesAdminComponent } from './modules-admin.component';

const FAKE_TRANSLATIONS: { [key: string]: string } = { 'Tr name': 'Nombre', 'Tr description': 'Descripcion', 'Tr needs': 'Requiere', 'Tr where': 'Donde' };
@Pipe({ name: 'translate', standalone: false }) class TranslatePipe implements PipeTransform { transform (v: any) { return FAKE_TRANSLATIONS[v] ?? v } }

/**
 * The Modules admin page is thin over the tested server routes; this pins that it calls the RIGHT
 * endpoint for each action and reads the response the server actually returns.
 */
describe('ModulesAdminComponent', () => {
  let fixture: ComponentFixture<ModulesAdminComponent>;
  let component: ModulesAdminComponent;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [ModulesAdminComponent, TranslatePipe],
      imports: [HttpClientTestingModule],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
    fixture = TestBed.createComponent(ModulesAdminComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const tick = () => new Promise(r => setTimeout(r));

  async function flushInit() {
    const p = component.ngOnInit();
    http.expectOne('/api/modules/available').flush([{ id: 'csv', type: 'system' }, { id: 'roster', type: 'system', runtime: 'nest' }]);
    await tick();
    http.expectOne('/nest/group/list').flush([{ _id: 'group-a', name: 'A' }]);
    await p;
  }

  it('loads the catalogue and the group list on init', async () => {
    await flushInit();
    expect(component.modules.map(m => m.id)).toEqual(['csv', 'roster']);
    expect(component.groups.length).toBe(1);
  });

  it('labels a group by its label field, id as fallback', () => {
    expect(component.groupName({ _id: 'group-a', label: 'test' })).toBe('test');
    expect(component.groupName({ _id: 'group-a' })).toBe('group-a');
  });

  it('reads the enabled set for the selected group', async () => {
    await flushInit();
    component.selectedGroupId = 'group-a';
    const p = component.onGroupChange();
    http.expectOne('/api/group-a/modules').flush([{ id: 'csv' }]);
    await p;
    expect(component.isEnabled({ id: 'csv' })).toBe(true);
  });

  it('enableForGroup POSTs the per-group enable and refreshes', async () => {
    await flushInit();
    component.selectedGroupId = 'group-a';
    const p = component.enableForGroup({ id: 'roster' });
    const req = http.expectOne('/api/group-a/modules/roster/enable');
    expect(req.request.method).toBe('POST');
    req.flush({ status: 'enabled', restartRequired: true });
    await tick();
    http.expectOne('/api/group-a/modules').flush([{ id: 'roster' }]); // the refresh
    await p;
    expect(component.message).toContain('restart required');
  });

  it('disableForGroup DELETEs and refreshes', async () => {
    await flushInit();
    component.selectedGroupId = 'group-a';
    const p = component.disableForGroup({ id: 'csv' });
    const req = http.expectOne('/api/group-a/modules/csv');
    expect(req.request.method).toBe('DELETE');
    req.flush({ status: 'disabled' });
    await tick();
    http.expectOne('/api/group-a/modules').flush([]); // the refresh
    await p;
    expect(component.message).toContain('disabled');
  });

  it('enableForAll POSTs the site-wide enable and reloads the catalogue', async () => {
    await flushInit();
    const p = component.enableForAll({ id: 'xlsform' });
    const req = http.expectOne('/api/modules/xlsform/enable-all');
    expect(req.request.method).toBe('POST');
    req.flush({ results: [{ groupId: 'group-a', status: 'enabled' }], restartRequired: false });
    await tick();
    http.expectOne('/api/modules/available').flush([]);
    await p;
    expect(component.message).toContain('1/1');
  });

  describe('cards', () => {
    const SENTENCE = 'System modules can be enabled by a system administrator and configured to reflect your needs.';
    const card = (over: any) => ({ name: 'N', description: 'D', needs: 'X', where: 'W', help: over.id, siteDefault: false, ...over });
    const csv = card({ id: 'csv', name: 'CSV export', status: { kind: 'system', on: true, perGroup: false } });
    const integrationOff = card({ id: 'integration', name: 'Integration', status: { kind: 'system', on: false, perGroup: true } });
    const integrationOn = card({ id: 'integration', name: 'Integration', status: { kind: 'system', on: true, perGroup: true } });
    const xlsform = card({ id: 'xlsform', name: 'XLSForm', status: { kind: 'group', on: false, perGroup: true } });

    async function render(modules: any[], groupId = '') {
      fixture.detectChanges();
      http.expectOne('/api/modules/available').flush(modules);
      await tick();
      http.expectOne('/nest/group/list').flush([{ _id: 'group-a' }]);
      await tick();
      component.selectedGroupId = groupId;
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    }
    const cardFor = (el: HTMLElement, id: string) => el.querySelector(`[data-module="${id}"]`) as HTMLElement;
    const buttons = (el: HTMLElement) => Array.from(el.querySelectorAll('button')).map(b => b.textContent!.trim());

    it('a system module that is on shows System · On, the fixed sentence, and no buttons', async () => {
      const c = cardFor(await render([csv], 'group-a'), 'csv');
      expect(c.textContent).toContain('System · On');
      expect(c.textContent).toContain(SENTENCE);
      expect(buttons(c)).toEqual([]);
    });

    it('integration without server setup shows System · Off and no Enable', async () => {
      const c = cardFor(await render([integrationOff], 'group-a'), 'integration');
      expect(c.textContent).toContain('System · Off');
      expect(c.textContent).toContain(SENTENCE);
      expect(buttons(c)).toEqual([]);
    });

    it('ADMIT: integration once set up offers Enable for this group, not the site-wide buttons', async () => {
      const c = cardFor(await render([integrationOn], 'group-a'), 'integration');
      expect(buttons(c)).toEqual(['Enable for this group']);
    });

    it('a group module offers Enable for all groups and Disable for all groups, and no sentence', async () => {
      const c = cardFor(await render([xlsform]), 'xlsform');
      expect(buttons(c)).toEqual(['Enable for all groups', 'Disable for all groups']);
      expect(c.textContent).not.toContain(SENTENCE);
    });

    it('shows the name, description, needs and where', async () => {
      const c = cardFor(await render([card({ id: 'roster', name: 'Roster', description: 'Imports.', needs: 'A restart.', where: 'Data menu', status: { kind: 'group', on: false, perGroup: true } })]), 'roster');
      for (const text of ['Roster', 'Imports.', 'A restart.', 'Data menu']) expect(c.textContent).toContain(text);
    });

    it('translates the module name, description, needs and where', async () => {
      const c = cardFor(await render([card({ id: 'roster', name: 'Tr name', description: 'Tr description', needs: 'Tr needs', where: 'Tr where', status: { kind: 'group', on: false, perGroup: true } })]), 'roster');
      for (const text of ['Nombre', 'Descripcion', 'Requiere', 'Donde']) expect(c.textContent).toContain(text);
      for (const text of ['Tr name', 'Tr description', 'Tr needs', 'Tr where']) expect(c.textContent).not.toContain(text);
    });

    it('shows Site default on a site-default module', async () => {
      const c = cardFor(await render([{ ...xlsform, siteDefault: true }]), 'xlsform');
      expect(c.textContent).toContain('Site default');
    });

    it('a group module shows no Enabled or Disabled chip until a group is chosen', async () => {
      const c = cardFor(await render([{ ...xlsform, siteDefault: true }]), 'xlsform');
      expect(c.querySelector('.chip.disabled')).toBeNull();
      expect(c.querySelector('.chip.enabled')).toBeNull();
    });

    it('ADMIT: with a group chosen, a group module shows its Enabled or Disabled chip', async () => {
      const c = cardFor(await render([xlsform], 'group-a'), 'xlsform');
      expect(c.querySelector('.chip.disabled')!.textContent!.trim()).toBe('Disabled');
    });

    it('the help link opens the help id page on the docs site', async () => {
      const a = cardFor(await render([xlsform]), 'xlsform').querySelector('a.help') as HTMLAnchorElement;
      expect(a.getAttribute('href')).toBe('https://docs.tangerinecentral.org/help/xlsform/');
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('aria-label')).toBe('Help for XLSForm');
    });

    it('a card without a help id shows no help link', async () => {
      const c = cardFor(await render([{ ...xlsform, help: undefined }]), 'xlsform');
      expect(c.querySelector('a.help')).toBeNull();
    });

    it('lists system modules before group modules', async () => {
      const el = await render([xlsform, csv, integrationOff]);
      const order = Array.from(el.querySelectorAll('[data-module]')).map(c => c.getAttribute('data-module'));
      expect(order).toEqual(['csv', 'integration', 'xlsform']);
    });

    it('the system sentence sits directly under the description', async () => {
      const c = cardFor(await render([csv]), 'csv');
      const description = c.querySelector('.description') as HTMLElement;
      expect(description.textContent!.trim()).toBe('D');
      expect(description.nextElementSibling!.textContent!.trim()).toBe(SENTENCE);
    });

    it('a divider separates the description from Needs and Where', async () => {
      const el = await render([csv, xlsform]);
      const systemDivider = cardFor(el, 'csv').querySelector('.card-text hr.divider') as HTMLElement;
      expect(systemDivider.previousElementSibling!.classList).toContain('system-note');
      expect(systemDivider.nextElementSibling!.textContent).toContain('Needs');
      const groupDivider = cardFor(el, 'xlsform').querySelector('.card-text hr.divider') as HTMLElement;
      expect(groupDivider.previousElementSibling!.classList).toContain('description');
    });

    it('puts the buttons in an actions column beside the text', async () => {
      const c = cardFor(await render([xlsform], 'group-a'), 'xlsform');
      expect(c.querySelector('.card-text .description')).not.toBeNull();
      expect(buttons(c.querySelector('.card-actions') as HTMLElement)).toEqual(['Enable for this group', 'Enable for all groups', 'Disable for all groups']);
    });

    it('every action button has a colour', async () => {
      const c = cardFor(await render([integrationOn, { ...xlsform }], 'group-a'), 'integration');
      const all = Array.from(fixture.nativeElement.querySelectorAll('.card-actions button')) as HTMLElement[];
      expect(all.length).toBe(4);
      for (const b of all) expect(b.getAttribute('color')).toBeTruthy();
      expect(c).not.toBeNull();
    });

    it('chip and canToggleGroup follow the status', () => {
      expect(component.chip(csv)).toBe('system-on');
      expect(component.chip(integrationOff)).toBe('system-off');
      expect(component.canToggleGroup(csv)).toBe(false);
      expect(component.canToggleGroup(integrationOff)).toBe(false);
      expect(component.canToggleGroup(integrationOn)).toBe(true);
      expect(component.canToggleGroup(xlsform)).toBe(true);
    });

    it('disableForAll POSTs the site-wide disable and reloads the catalogue', async () => {
      const p = component.disableForAll({ id: 'xlsform' });
      const req = http.expectOne('/api/modules/xlsform/disable-all');
      expect(req.request.method).toBe('POST');
      req.flush({ results: [{ groupId: 'group-a', status: 'disabled' }] });
      await tick();
      http.expectOne('/api/modules/available').flush([]);
      await p;
      expect(component.message).toContain('1/1');
    });
  });
});
