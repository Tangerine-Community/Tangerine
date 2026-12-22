import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HasAPermissionDirective } from './has-a-permission.directive';
import { HasAllPermissionsDirective } from './has-all-permissions.directive';
import { HasSomePermissionsDirective } from './has-some-permissions.directive';
import { AuthenticationService } from '../_services/authentication.service';

/**
 * Real DOM show/hide: the *appHas*Permission structural directives render their host element only when
 * the user holds the permission(s). One case per permission the app actually gates on, so a renamed or
 * dropped permission string surfaces as a failing render here.
 */

// Every group permission referenced by an *appHasAPermission in the app's templates.
const GROUP_PERMISSIONS = [
  'can_access_author', 'can_access_cases', 'can_access_configure',
  'can_access_configure_location_list', 'can_access_configure_sync', 'can_access_dashboard',
  'can_access_data', 'can_access_database_conflicts', 'can_access_deploy',
  'can_access_download_csv', 'can_access_forms', 'can_access_issues', 'can_access_media',
  'can_access_security', 'can_access_uploads', 'can_archive_cases', 'can_archive_events',
  'can_archive_forms', 'can_delete_cases', 'can_manage_forms', 'can_manage_group_roles',
  'can_manage_group_users', 'can_restore_conflict_event', 'can_unarchive_cases',
  'can_unarchive_events', 'can_unarchive_forms',
];

// A stub whose grant set the test controls. Mirrors the real service's predicate semantics.
class AuthStub {
  granted = new Set<string>();
  async doesUserHaveAPermission(_g: string, p: string) { return this.granted.has(p); }
  async doesUserHaveAllPermissions(_g: string, ps: string[] = []) { return ps.every(p => this.granted.has(p)); }
  async doesUserHaveSomePermissions(_g: string, ps: string[] = []) { return ps.some(p => this.granted.has(p)); }
}

@Component({
  standalone: false,
  template: `
    <div class="one"  *appHasAPermission="let i; group:'g1'; permission:perm">ONE</div>
    <div class="all"  *appHasAllPermissions="let i; group:'g1'; permissions:perms">ALL</div>
    <div class="some" *appHasSomePermissions="let i; group:'g1'; permissions:perms">SOME</div>
  `,
})
class HostComponent {
  perm = '';
  perms: string[] = [];
}

describe('Permission directives (DOM show/hide)', () => {
  let auth: AuthStub;
  let fixture: ComponentFixture<HostComponent>;

  beforeEach(() => {
    auth = new AuthStub();
    TestBed.configureTestingModule({
      declarations: [HostComponent, HasAPermissionDirective, HasAllPermissionsDirective, HasSomePermissionsDirective],
      providers: [{ provide: AuthenticationService, useValue: auth }],
    });
    fixture = TestBed.createComponent(HostComponent);
  });

  const render = async () => {
    fixture.detectChanges();     // runs the directives' ngOnInit (async)
    await fixture.whenStable();   // let the permission promises resolve
    fixture.detectChanges();      // apply the created/cleared views
  };

  describe('appHasAPermission — one case per real permission', () => {
    for (const p of GROUP_PERMISSIONS) {
      it(`shows the element when '${p}' is granted, hides it when not`, async () => {
        fixture.componentInstance.perm = p;

        auth.granted = new Set([p]);
        await render();
        expect(fixture.nativeElement.querySelector('.one')).withContext(`granted ${p}`).not.toBeNull();

        auth.granted = new Set();
        TestBed.resetTestingModule();
        // rebuild for the denied half so the directive re-evaluates from scratch
        auth = new AuthStub();
        TestBed.configureTestingModule({
          declarations: [HostComponent, HasAPermissionDirective, HasAllPermissionsDirective, HasSomePermissionsDirective],
          providers: [{ provide: AuthenticationService, useValue: auth }],
        });
        fixture = TestBed.createComponent(HostComponent);
        fixture.componentInstance.perm = p;
        await render();
        expect(fixture.nativeElement.querySelector('.one')).withContext(`denied ${p}`).toBeNull();
      });
    }
  });

  it('appHasAllPermissions requires ALL listed permissions', async () => {
    fixture.componentInstance.perms = ['can_access_configure', 'can_access_deploy'];
    auth.granted = new Set(['can_access_configure']); // only one of two
    await render();
    expect(fixture.nativeElement.querySelector('.all')).toBeNull();
  });

  it('appHasAllPermissions shows when every listed permission is held', async () => {
    fixture.componentInstance.perms = ['can_access_configure', 'can_access_deploy'];
    auth.granted = new Set(['can_access_configure', 'can_access_deploy']);
    await render();
    expect(fixture.nativeElement.querySelector('.all')).not.toBeNull();
  });

  it('appHasSomePermissions shows when at least one is held', async () => {
    fixture.componentInstance.perms = ['can_access_data', 'can_access_media'];
    auth.granted = new Set(['can_access_media']);
    await render();
    expect(fixture.nativeElement.querySelector('.some')).not.toBeNull();
  });

  it('appHasSomePermissions hides when none is held', async () => {
    fixture.componentInstance.perms = ['can_access_data', 'can_access_media'];
    auth.granted = new Set(['can_access_forms']);
    await render();
    expect(fixture.nativeElement.querySelector('.some')).toBeNull();
  });
});
