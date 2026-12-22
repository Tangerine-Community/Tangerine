import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as XLSX from 'xlsx';
import { PrintFormAsTableComponent } from './print-form-as-table.component';
import { TangerineFormsService } from '../services/tangerine-forms.service';
import { GroupsService } from '../services/groups.service';
import { AppConfigService } from 'src/app/shared/_services/app-config.service';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';

/**
 * The "Form Metadata" printout export: a form's inputs, its metadata, and its form/section hooks each
 * become a named sheet in one data-dictionary workbook. The two metadata surfaces the screen shows are
 * the 'form metadata' and 'section hooks' sheets — assert both are produced.
 */
describe('PrintFormAsTableComponent (data-dictionary export)', () => {
  let component: PrintFormAsTableComponent;

  beforeEach(() => {
    spyOn(PrintFormAsTableComponent.prototype, 'ngOnInit').and.resolveTo();
    TestBed.configureTestingModule({
      declarations: [PrintFormAsTableComponent],
      providers: [
        { provide: TangerineFormsService, useValue: {} },
        { provide: GroupsService, useValue: {} },
        { provide: AppConfigService, useValue: {} },
        { provide: HttpClient, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => 'form-1' } } } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    TestBed.overrideComponent(PrintFormAsTableComponent, { set: { template: '' } });
    component = TestBed.createComponent(PrintFormAsTableComponent).componentInstance;

    component.formId = 'my form/id';
    component.formsArray = [{ sectionId: 's1', name: 'q1', label: 'Q1', inputType: 'single', options: '1 "Yes"' }];
    component.formMetadata = { groupLabel: 'G', groupId: 'g1', title: 'T', id: 'form-1' };
    (component as any).onSubmit = 'x';
    (component as any).onReSubmit = '';
    (component as any).onChange = '';
    (component as any).onOpen = '';
    component.sectionHooksArray = [{ sectionId: 's1', onSubmit: 'x', onReSubmit: '', onChange: '', onOpen: '' }];
  });

  it('exports one workbook with input, metadata and hooks sheets', () => {
    // book_append_sheet is on the mutable utils object (spyable); callThrough keeps the workbook valid so
    // the real writeFile (a frozen ESM export we cannot spy) just performs its harmless headless download.
    const appendSpy = spyOn(XLSX.utils, 'book_append_sheet').and.callThrough();

    component.export();

    const sheetNames = appendSpy.calls.allArgs().map(args => args[2]);
    expect(sheetNames).toEqual(['form inputs', 'form metadata', 'form hooks', 'section hooks']);
    expect(component.isExporting).toBe(false);
  });
});
