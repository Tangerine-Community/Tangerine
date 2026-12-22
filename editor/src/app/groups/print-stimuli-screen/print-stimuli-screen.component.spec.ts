import { Pipe, PipeTransform, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { PrintStimuliScreenComponent } from './print-stimuli-screen.component';
import { TangerineFormsService } from '../services/tangerine-forms.service';
import { GroupsService } from '../services/groups.service';
import { ActivatedRoute } from '@angular/router';

/**
 * The stimuli print screen loads the form.html for the routed (groupId, formId) and builds the printable
 * stimuli from it. We assert the fetch + group resolution; the tangy-form.getMeta() grid build depends on
 * the upgraded web component and is out of unit scope.
 */
@Pipe({ name: 'translate', standalone: false })
class StubTranslatePipe implements PipeTransform { transform(v: any) { return v; } }

describe('PrintStimuliScreenComponent', () => {
  let fixture: ComponentFixture<PrintStimuliScreenComponent>;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [PrintStimuliScreenComponent, StubTranslatePipe],
      imports: [HttpClientTestingModule],
      providers: [
        { provide: GroupsService, useValue: { getGroupInfo: async () => ({ _id: 'g9', label: 'Stimuli Group' }) } },
        { provide: TangerineFormsService, useValue: { getFormsInfo: async () => [{ id: 'form-9', title: 'T' }] } },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: (k: string) => (k === 'groupId' ? 'g9' : 'form-9') } } } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    httpMock = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(PrintStimuliScreenComponent);
  });

  it('requests the selected form\'s form.html and resolves its group', async () => {
    fixture.detectChanges();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();

    const req = httpMock.expectOne('/editor/g9/content/form-9/form.html');
    expect(req.request.method).toBe('GET');
    // Left unflushed: flushing injects the live tangy-form web component (getMeta path) which crashes
    // headless. The fetch + group resolution asserted here are the behaviour under test.
    expect(fixture.componentInstance.groupDetails.label).toBe('Stimuli Group');
  });
});
