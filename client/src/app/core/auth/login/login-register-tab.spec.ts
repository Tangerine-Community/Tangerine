/**
 * The login screen's register tab goes to `/register` for As-is groups and `/self-register` for improved groups.
 * Rendered with the real template.
 * Import '../../../app.module' first: UserService import cycle.
 */
import '../../../app.module'
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { FormsModule } from '@angular/forms'
import { ActivatedRoute } from '@angular/router'
import { RouterTestingModule } from '@angular/router/testing'
import { LoginComponent } from './login.component'
import { MockTranslatePipe } from '../../../mocks/pipes/mock-translate.pipe'
import { UserService } from '../../../shared/_services/user.service'
import { VariableService } from '../../../shared/_services/variable.service'
import { AppConfigService } from '../../../shared/_services/app-config.service'
import { ImprovedCredentialService } from '../../../sync/improved-credential.service'

async function registerTabsFor(appConfig: any): Promise<Array<string>> {
  TestBed.resetTestingModule()
  TestBed.configureTestingModule({
    declarations: [LoginComponent, MockTranslatePipe],
    imports: [FormsModule, RouterTestingModule],
    providers: [
      { provide: ActivatedRoute, useValue: { snapshot: { queryParams: {} } } },
      { provide: UserService, useValue: { isLoggedIn: () => false, getUsernames: async () => [] } },
      { provide: VariableService, useValue: { get: async (key: string) => key === 'installed' ? true : undefined } },
      { provide: AppConfigService, useValue: { getAppConfig: async () => appConfig } },
      { provide: ImprovedCredentialService, useValue: {} }
    ],
    schemas: [CUSTOM_ELEMENTS_SCHEMA]
  })
  const fixture = TestBed.createComponent(LoginComponent)
  fixture.detectChanges()
  await fixture.whenStable()
  fixture.detectChanges()
  const tabs: Array<HTMLElement> = Array.from(fixture.nativeElement.querySelectorAll('paper-tab'))
  const targets = tabs
    .filter(tab => /REGISTER/.test(tab.textContent || ''))
    .map(tab => tab.getAttribute('routerLink') || tab.getAttribute('routerlink') || '')
  fixture.destroy()
  return targets
}

describe('LoginComponent — the REGISTER tab', () => {

  it('goes to the legacy form on an As-is (legacy) group', async () => {
    expect(await registerTabsFor({ syncCompatibilityMode: 'legacy' })).toEqual(['/register'])
  })

  it('goes to the legacy form on a group whose app-config has no sync mode at all', async () => {
    expect(await registerTabsFor({})).toEqual(['/register'])
  })

  it('goes to the wizard, and only the wizard, on an improved group', async () => {
    expect(await registerTabsFor({ syncCompatibilityMode: 'improved' })).toEqual(['/self-register'])
  })
})
