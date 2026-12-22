import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { ConfigureGroupSecurityComponent } from './configure-group-security.component'
import { HasAPermissionDirective } from '../../core/auth/_directives/has-a-permission.directive'
import { AuthenticationService } from '../../core/auth/_services/authentication.service'

/**
 * Security screen: the Roles tab (what each role grants, add/edit role) is for role managers only.
 * The server gates role writes on can_manage_group_roles; user managers still read roles to assign
 * them, from the Users tab.
 */
@Pipe({ name: 'translate', standalone: false }) class TranslatePipe implements PipeTransform { transform (v: any) { return v } }

const GROUP = 'group-sunrise'

async function tabs (permissions: string[], heldIn = GROUP) {
  localStorage.setItem('permissions', JSON.stringify({ groupPermissions: [{ groupName: heldIn, permissions }] }))
  window.location.hash = `#/groups/${GROUP}/configure/security`
  await TestBed.configureTestingModule({
    declarations: [ConfigureGroupSecurityComponent, HasAPermissionDirective, TranslatePipe],
    providers: [{ provide: AuthenticationService, useValue: Object.create(AuthenticationService.prototype) }],
    schemas: [NO_ERRORS_SCHEMA],
  }).compileComponents()
  const fixture = TestBed.createComponent(ConfigureGroupSecurityComponent)
  fixture.detectChanges()
  await fixture.whenStable()
  fixture.detectChanges()
  return Array.from((<HTMLElement>fixture.nativeElement).querySelectorAll('mat-tab')).map(t => t.getAttribute('label') || (<any>t).label)
}

describe('Security screen — Roles tab', () => {
  afterEach(() => { localStorage.removeItem('permissions'); window.location.hash = ''; TestBed.resetTestingModule() })

  it('ADMIT: a role manager sees Users and Roles', async () => {
    expect(await tabs(['can_access_security', 'can_manage_group_roles'])).toEqual(['Users', 'Roles'])
  })

  it('a user manager sees Users only', async () => {
    expect(await tabs(['can_access_security', 'can_manage_group_users'])).toEqual(['Users'])
  })

  it('a role manager of ANOTHER group sees Users only', async () => {
    expect(await tabs(['can_access_security', 'can_manage_group_roles'], 'group-harbour')).toEqual(['Users'])
  })
})
