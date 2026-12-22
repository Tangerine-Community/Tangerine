/**
 * The login form must be readable by the browser's password manager: Chrome ignores a <select>,
 * so a hidden `autocomplete="username"` text field mirrors the chosen name.
 *
 * WARNING: import '../../../app.module' FIRST -- the `UserService` import cycle.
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

async function render(appConfig: any) {
  TestBed.resetTestingModule()
  TestBed.configureTestingModule({
    declarations: [LoginComponent, MockTranslatePipe],
    imports: [FormsModule, RouterTestingModule],
    providers: [
      { provide: ActivatedRoute, useValue: { snapshot: { queryParams: {} } } },
      { provide: UserService, useValue: { isLoggedIn: () => false, getUsernames: async () => ['zawadi', 'amani'] } },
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
  return fixture
}

describe('LoginComponent -- password manager', () => {

  it('marks the password field as the current password', async () => {
    const fixture = await render({ listUsernamesOnLoginScreen: true })
    const password: HTMLInputElement = fixture.nativeElement.querySelector('input[name=password]')
    expect(password.getAttribute('autocomplete')).toBe('current-password')
    fixture.destroy()
  })

  it('with a username dropdown, a username field carries the chosen name', async () => {
    const fixture = await render({ listUsernamesOnLoginScreen: true })
    fixture.componentInstance.user.username = 'zawadi'
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
    const fields: HTMLInputElement[] = Array.from(fixture.nativeElement.querySelectorAll('input[autocomplete=username]'))
    expect(fields.length).toBe(1)
    expect(fields[0].value).toBe('zawadi')
    fixture.destroy()
  })

  it('with a typed username, the username box is the username field', async () => {
    const fixture = await render({ listUsernamesOnLoginScreen: false })
    const fields: HTMLInputElement[] = Array.from(fixture.nativeElement.querySelectorAll('input[autocomplete=username]'))
    expect(fields.map(f => f.id)).toEqual(['username'])
    fixture.destroy()
  })
})
