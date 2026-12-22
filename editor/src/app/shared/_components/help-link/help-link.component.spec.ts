import { TestBed } from '@angular/core/testing';
import { Component, NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { HelpLinkComponent } from './help-link.component';
import { helpUrl } from '../../help-url';
import { BreadcrumbComponent } from '../breadcrumb/breadcrumb.component';
import { GroupsService } from '../../../groups/services/groups.service';
import { MenuService } from '../../_services/menu.service';

@Pipe({ name: 'translate', standalone: false }) class TranslatePipe implements PipeTransform { transform (v: any) { return v } }
@Pipe({ name: 'unsanitizeHtml', standalone: false }) class UnsanitizePipe implements PipeTransform { transform (v: any) { return v } }

@Component({ standalone: false, template: `<app-breadcrumb [title]="'T'" [help]="help"></app-breadcrumb>` })
class HostComponent { help: string }

describe('help links', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [HelpLinkComponent, BreadcrumbComponent, HostComponent, TranslatePipe, UnsanitizePipe],
      providers: [
        { provide: GroupsService, useValue: { getGroupInfo: async () => ({ label: 'G', _id: 'g' }) } },
        { provide: MenuService, useValue: { setContext: () => {} } }
      ],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
  });

  it('helpUrl builds the docs help address for an id', () => {
    expect(helpUrl('modules')).toBe('https://docs.tangerinecentral.org/help/modules/');
  });

  it('renders one link to the help page that opens in a new tab', () => {
    const fixture = TestBed.createComponent(HelpLinkComponent);
    fixture.componentInstance.help = 'forms';
    fixture.detectChanges();
    const links = fixture.nativeElement.querySelectorAll('a');
    expect(links.length).toBe(1);
    const a = links[0] as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe(helpUrl('forms'));
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(a.getAttribute('aria-label')).toBe('Help');
    expect(a.textContent.trim()).toBe('help_outline');
  });

  it('renders no link without a help id', () => {
    const fixture = TestBed.createComponent(HelpLinkComponent);
    fixture.componentInstance.help = '';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a')).toBeNull();
  });

  it('the breadcrumb shows the help link for its help id', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.help = 'release';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('h1 a[href="https://docs.tangerinecentral.org/help/release/"]')).not.toBeNull();
  });

  it('the breadcrumb shows no help link without a help id', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('h1 a')).toBeNull();
  });
});
