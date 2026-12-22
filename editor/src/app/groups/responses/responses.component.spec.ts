import { Pipe, PipeTransform, NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ResponsesComponent } from './responses.component';
import { GroupsService } from '../services/groups.service';
import { TangerineFormsService } from '../services/tangerine-forms.service';
import { AppConfigService } from 'src/app/shared/_services/app-config.service';
import { ActivatedRoute, Router } from '@angular/router';

/**
 * The uploads/responses list and its "Filter by form" control: unfiltered pulls all forms,
 * choosing a form pulls only it and resets paging, hideFilterBy hides the bar.
 */
@Pipe({ name: 'translate', standalone: false })
class StubTranslatePipe implements PipeTransform { transform(v: any) { return v; } }
@Pipe({ name: 'formTitleFromInfo', standalone: false })
class StubFormTitlePipe implements PipeTransform { transform(v: any) { return v?.id ?? ''; } }

describe('ResponsesComponent (uploads list filter)', () => {
  let httpMock: HttpTestingController;
  const groups = { getLocationLists: async () => [] };

  function make(): ResponsesComponent {
    TestBed.configureTestingModule({
      declarations: [ResponsesComponent, StubTranslatePipe, StubFormTitlePipe],
      imports: [HttpClientTestingModule],
      providers: [
        { provide: GroupsService, useValue: groups },
        { provide: TangerineFormsService, useValue: { getFormsInfo: async () => [] } },
        { provide: AppConfigService, useValue: {} },
        { provide: ActivatedRoute, useValue: { params: { subscribe: () => {} } } },
        { provide: Router, useValue: {} },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    httpMock = TestBed.inject(HttpTestingController);
    const c = TestBed.createComponent(ResponsesComponent).componentInstance;
    c.groupId = 'g1';
    return c;
  }

  // Reset httpMock: a test that skips make() would otherwise verify the previous test's controller.
  afterEach(() => { if (httpMock) { httpMock.verify(); } httpMock = undefined; });

  it('unfiltered list requests every form\'s responses', async () => {
    const c = make();
    c.filterBy = '*';
    const done = c.getResponses();
    await Promise.resolve(); await Promise.resolve();
    const req = httpMock.expectOne(`/group-responses/responses/g1?limit=${c.limit}&skip=${c.skip}`);
    req.flush([]);
    await done;
    expect(req.request.method).toBe('GET');
  });

  it('choosing a form filters the list to that form and resets paging', async () => {
    const c = make();
    c.skip = 40;
    const done = c.filterByForm({ target: { value: 'form-123' } });
    await Promise.resolve(); await Promise.resolve();
    const req = httpMock.expectOne(`/group-responses/byFormId/g1/form-123?limit=${c.limit}&skip=0`);
    req.flush([]);
    await done;
    expect(c.filterBy).toBe('form-123');
    expect(c.skip).toBe(0);
  });

  // Run-5 #6: the id search reads from the same gated route, with the id encoded as a query value.
  it('searching by id asks the one responses route for that id', async () => {
    const c = make();
    c.searchResults = { nativeElement: { innerHTML: '' } } as any;
    const done = c.onSearch('ab&c');
    await Promise.resolve(); await Promise.resolve();
    const req = httpMock.expectOne(`/group-responses/responses/g1?limit=${c.limit}&skip=${c.skip}&id=ab%26c`);
    req.flush([]);
    await done;
    expect(req.request.method).toBe('GET');
  });

  it('hideFilterBy toggles the filter bar in the DOM', () => {
    spyOn(ResponsesComponent.prototype, 'ngOnInit').and.resolveTo();
    TestBed.configureTestingModule({
      declarations: [ResponsesComponent, StubTranslatePipe, StubFormTitlePipe],
      imports: [HttpClientTestingModule],
      providers: [
        { provide: GroupsService, useValue: groups },
        { provide: TangerineFormsService, useValue: { getFormsInfo: async () => [] } },
        { provide: AppConfigService, useValue: {} },
        { provide: ActivatedRoute, useValue: { params: { subscribe: () => {} } } },
        { provide: Router, useValue: {} },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(ResponsesComponent);
    fixture.componentInstance.groupId = 'g1';

    fixture.componentInstance.hideFilterBy = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#filter')).withContext('filter shown').not.toBeNull();

    fixture.componentInstance.hideFilterBy = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#filter')).withContext('filter hidden').toBeNull();
  });
});
