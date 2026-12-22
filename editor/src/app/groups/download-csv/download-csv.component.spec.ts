import { Pipe, PipeTransform, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DownloadCsvComponent } from './download-csv.component';
import { GroupsService } from '../services/groups.service';
import { TangerineFormsService } from '../services/tangerine-forms.service';
import { ActivatedRoute } from '@angular/router';
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';

/**
 * The Download CSV screen's month/year/PII filter. Clicking submit must pass exactly the chosen filter
 * through to groupsService.downloadCSV; a half-set month/year is refused before any request.
 * ngOnInit (route subscription + forms lookup) is stubbed; the filter is what we exercise.
 */
@Pipe({ name: 'translate', standalone: false })
class StubTranslatePipe implements PipeTransform { transform(v: any) { return v; } }

describe('DownloadCsvComponent (filter)', () => {
  let fixture: ComponentFixture<DownloadCsvComponent>;
  let component: DownloadCsvComponent;
  let groups: jasmine.SpyObj<GroupsService>;
  let appDialog: jasmine.SpyObj<AppDialogService>;

  beforeEach(() => {
    groups = jasmine.createSpyObj('GroupsService', ['downloadCSV', 'checkCSVDownloadStatus']);
    groups.downloadCSV.and.resolveTo({ stateUrl: '/state', downloadUrl: '/dl' });
    spyOn(window, 'setInterval').and.returnValue(0 as any); // don't start the poll loop
    appDialog = jasmine.createSpyObj('AppDialogService', ['alert', 'confirm']);
    appDialog.alert.and.resolveTo();
    spyOn(DownloadCsvComponent.prototype, 'ngOnInit').and.resolveTo();

    TestBed.configureTestingModule({
      declarations: [DownloadCsvComponent, StubTranslatePipe],
      providers: [
        { provide: GroupsService, useValue: groups },
        { provide: AppDialogService, useValue: appDialog },
        { provide: TangerineFormsService, useValue: { getFormsInfo: async () => [] } },
        { provide: ActivatedRoute, useValue: { params: { subscribe: () => {} } } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    fixture = TestBed.createComponent(DownloadCsvComponent);
    component = fixture.componentInstance;
    component.groupName = 'g1';
    component.formId = 'f1';
    fixture.detectChanges();
  });

  const clickSubmit = () =>
    fixture.debugElement.query(By.css('paper-button')).triggerEventHandler('click', null);

  it('unfiltered submit downloads the whole form (month/year "*", PII included)', async () => {
    clickSubmit();
    await fixture.whenStable();
    expect(appDialog.alert).not.toHaveBeenCalled();
    expect(groups.downloadCSV).toHaveBeenCalledWith('g1', 'f1', '*', '*', false);
  });

  it('a chosen month, year and Exclude-PII pass straight through to the request', async () => {
    component.selectedMonth = 'Mar';
    component.selectedYear = 2024 as any;
    component.excludePII = true;

    clickSubmit();
    await fixture.whenStable();
    expect(groups.downloadCSV).toHaveBeenCalledWith('g1', 'f1', 2024 as any, 'Mar', true);
  });

  it('refuses a half-set filter (month without year) and makes no request', async () => {
    component.selectedMonth = 'Mar';
    component.selectedYear = '*';

    clickSubmit();
    await fixture.whenStable();
    expect(appDialog.alert).toHaveBeenCalled();
    expect(groups.downloadCSV).not.toHaveBeenCalled();
  });

  it('renders the submit control', () => {
    expect(fixture.debugElement.query(By.css('paper-button'))).not.toBeNull();
  });
});
