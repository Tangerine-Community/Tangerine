import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { ActivatedRoute } from '@angular/router'
import { MatDialog } from '@angular/material/dialog'
import { ReleaseOnlineSurveyComponent } from './release-online-survey.component'
import { HasAPermissionDirective } from '../../core/auth/_directives/has-a-permission.directive'
import { AuthenticationService } from '../../core/auth/_services/authentication.service'
import { GroupsService } from '../services/groups.service'
import { TangerineFormsService } from '../services/tangerine-forms.service'
import { TangyErrorHandler } from '../../shared/_services/tangy-error-handler.service'
import { ProcessMonitorService } from '../../shared/_services/process-monitor.service'

/**
 * Online Surveys screen: who is offered publish/unpublish (the server gates on can_access_releases) and what
 * the screen says after a save. Renders the real template with the real permission directive.
 */
@Pipe({ name: 'formTitleFromInfo', standalone: false }) class TitlePipe implements PipeTransform { transform (f: any) { return f.title } }
@Pipe({ name: 'unsanitizeHtml', standalone: false }) class UnsanitizePipe implements PipeTransform { transform (v: any) { return v } }
@Pipe({ name: 'translate', standalone: false }) class TranslatePipe implements PipeTransform { transform (v: any) { return v } }

const GROUP = 'group-sunrise'

function storePermissions (permissions: string[]) {
  localStorage.setItem('permissions', JSON.stringify({ groupPermissions: [{ groupName: GROUP, permissions }] }))
}

async function render (permissions: string[]) {
  storePermissions(permissions)
  await TestBed.configureTestingModule({
    declarations: [ReleaseOnlineSurveyComponent, HasAPermissionDirective, TitlePipe, UnsanitizePipe, TranslatePipe],
    providers: [
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => GROUP } } } },
      { provide: GroupsService, useValue: {} },
      { provide: TangerineFormsService, useValue: {} },
      { provide: TangyErrorHandler, useValue: { handleError () {} } },
      { provide: ProcessMonitorService, useValue: {} },
      { provide: MatDialog, useValue: {} },
      // The real permission check (reads the stored group permissions); no HTTP is needed for it.
      { provide: AuthenticationService, useValue: Object.create(AuthenticationService.prototype) },
    ],
    schemas: [NO_ERRORS_SCHEMA],
  }).compileComponents()
  const fixture = TestBed.createComponent(ReleaseOnlineSurveyComponent)
  const component = fixture.componentInstance
  component.group = { _id: GROUP }
  component.publishedSurveys = [{ id: 'f1', title: 'Published one', published: true }]
  component.unPublishedSurveys = [{ id: 'f2', title: 'Draft one', published: false }]
  fixture.detectChanges()
  await fixture.whenStable()
  fixture.detectChanges()
  const el: HTMLElement = fixture.nativeElement
  const icons = (name: string) => Array.from(el.querySelectorAll('mat-list-item button i')).filter(i => i.textContent.trim() === name).length
  return { unpublish: icons('unpublished'), publish: icons('published_with_changes'), lock: icons('lock') }
}

describe('Online Surveys screen — publish buttons follow can_access_releases', () => {
  afterEach(() => { localStorage.removeItem('permissions'); TestBed.resetTestingModule() })

  it('ADMIT: a releaser is offered publish, publish-locked and unpublish', async () => {
    const shown = await render(['can_access_deploy', 'can_access_releases'])
    expect(shown.unpublish).toBe(1)
    expect(shown.publish).toBe(1)
    expect(shown.lock).toBe(1)
  })

  it('a form editor without release permission is offered none of them', async () => {
    const shown = await render(['can_access_author', 'can_manage_forms'])
    expect(shown.unpublish).toBe(0)
    expect(shown.publish).toBe(0)
    expect(shown.lock).toBe(0)
  })

  it('a member with neither permission is offered none of them', async () => {
    const shown = await render(['can_access_forms'])
    expect(shown.unpublish + shown.publish + shown.lock).toBe(0)
  })
})

describe('Online Surveys screen — what it says after a save', () => {
  function makeComponent (publishSurvey: () => Promise<any>) {
    const said: string[] = []
    const groupsService: any = {
      publishSurvey, unPublishSurvey: publishSurvey,
      getGroupInfo: async () => ({ _id: GROUP }),
      getOnlineSurveys: async () => [],
    }
    const formsService: any = { getFormsInfo: async () => [] }
    const monitor: any = { start: () => ({ id: 1 }), stop () {} }
    const component = new ReleaseOnlineSurveyComponent(<any>{}, groupsService, <any>{ handleError: (m: string) => said.push(m) }, formsService, monitor, <any>{})
    component.groupId = GROUP
    return { component, said }
  }

  it('ADMIT: reports success only after the server saved', async () => {
    const { component, said } = makeComponent(async () => ({}))
    await component.publishSurvey('f2', 'Draft one', false)
    expect(said).toEqual(['Survey Published Successfully.'])
  })

  it('a refused publish (403) is reported as a failed save, never as success', async () => {
    const { component, said } = makeComponent(async () => { throw { status: 403 } })
    await component.publishSurvey('f2', 'Draft one', false)
    expect(said).toEqual(['Error saving. Please try again.'])
  })

  it('a refused unpublish is reported as a failed save, never as success', async () => {
    const { component, said } = makeComponent(async () => { throw { status: 403 } })
    await component.unPublishSurvey('f1')
    expect(said).toEqual(['Error saving. Please try again.'])
  })

  it('no answer at all is reported as unreachable', async () => {
    const { component, said } = makeComponent(async () => { throw new Error('offline') })
    await component.publishSurvey('f2', 'Draft one', false)
    expect(said).toEqual(['Could Not Contact Server.'])
  })
})
