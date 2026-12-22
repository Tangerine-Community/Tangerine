import { NewCsvDataSetComponent } from './new-csv-data-set/new-csv-data-set.component'
import { GroupDevicePasswordPolicyComponent } from './group-device-password-policy/group-device-password-policy.component'

/**
 * Request Spreadsheets and Password Policy must read app-config.json from the route's groupId at
 * /editor/<group>/content/app-config.json, not a path relative to the page address.
 */
const GROUP = 'group-sunrise'
const CONTENT = `/editor/${GROUP}/content/app-config.json`
const STRONG = '(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}'

type Persona = { memberOf: string[], canManageForms?: boolean }
const DATA_MANAGER: Persona = { memberOf: [GROUP] }
const SECURITY_ADMIN: Persona = { memberOf: [GROUP], canManageForms: true }
const MEMBER_WITHOUT_FORMS: Persona = { memberOf: [GROUP], canManageForms: false }
const OUTSIDER: Persona = { memberOf: ['group-harbour'] }

function serverFor (persona: Persona, appConfig: any) {
  const got: string[] = []
  const posted: any[] = []
  const refuse = (status: number) => ({ toPromise: () => Promise.reject({ status }) })
  const answer = (body: any) => ({ toPromise: () => Promise.resolve(body) })
  const http: any = {
    get: (url: string) => {
      got.push(url)
      const m = /^\/editor\/([^/]+)\/content\/app-config\.json$/.exec(url)
      if (!m) { return refuse(404) }
      return persona.memberOf.includes(m[1]) ? answer(JSON.parse(JSON.stringify(appConfig))) : refuse(403)
    },
    post: (url: string, body: any) => {
      posted.push({ url, body })
      return persona.canManageForms && persona.memberOf.includes(body.groupId) ? answer({}) : refuse(403)
    },
  }
  return { http, got, posted }
}

const route: any = { snapshot: { paramMap: { get: (k: string) => k === 'groupId' ? GROUP : null } } }

describe('Request Spreadsheets — reads this group\'s app-config.json', () => {
  function make (persona: Persona, appConfig: any) {
    const server = serverFor(persona, appConfig)
    const said: string[] = []
    const formsService: any = {
      listCsvTemplates: async () => [],
      getFormsInfo: async () => [{ id: 'f1', title: 'Reading' }, { id: 'f2', title: 'Maths', archived: true }],
    }
    const serverConfig: any = { getServerConfig: async () => ({ enabledModules: [] }) }
    const component = new NewCsvDataSetComponent(<any>{}, route, formsService, <any>{}, serverConfig, server.http, <any>{ handleError: (m: string) => said.push(m) }, <any>{})
    return { component, said, ...server }
  }

  it('reads the group content path, never the editor bundle', async () => {
    const { component, got } = make(DATA_MANAGER, {})
    await component.ngOnInit()
    expect(got).toEqual([CONTENT])
  })

  it('ADMIT: a data manager of the group gets the form list, active and archived', async () => {
    const { component, said } = make(DATA_MANAGER, {})
    await component.ngOnInit()
    expect(said).toEqual([])
    expect(component.activeForms.map((f: any) => f.id)).toEqual(['f1'])
    expect(component.archivedForms.map((f: any) => f.id)).toEqual(['f2'])
  })

  it('ADMIT: a Teach group with attendance on also offers Attendance, Behavior and Scores', async () => {
    const { component } = make(DATA_MANAGER, { teachProperties: { useAttendanceFeature: true } })
    await component.ngOnInit()
    expect(component.activeForms.map((f: any) => f.id)).toEqual(['f1', 'attendance', 'behavior', 'scores'])
  })

  it('a user outside the group (403) gets no form list and an error', async () => {
    const { component, said } = make(OUTSIDER, {})
    await component.ngOnInit()
    expect(component.activeForms).toBeUndefined()
    expect(said).toEqual(['Could Not Contact Server.'])
  })
})

describe('Password Policy for Device Accounts — reads and saves this group\'s app-config.json', () => {
  function make (persona: Persona, appConfig: any) {
    const server = serverFor(persona, appConfig)
    const stopped: number[] = []
    const monitor: any = { start: () => ({ id: 7 }), stop: (id: number) => stopped.push(id) }
    const component: any = new (<any>GroupDevicePasswordPolicyComponent)(monitor, server.http, route)
    component.passwordPolicyCategoryEl = { nativeElement: { value: [
      { name: 'no_password', value: '' }, { name: 'no_password_policy', value: '' },
      { name: 'strong_password_policy', value: '' }, { name: 'custom_password_policy', value: '' },
    ] } }
    return { component, stopped, ...server }
  }

  it('reads the group content path, never the editor bundle', async () => {
    const { component, got } = make(SECURITY_ADMIN, { passwordPolicy: STRONG })
    await component.ngOnInit()
    expect(got).toEqual([CONTENT])
  })

  it('ADMIT: a member of the group sees the group\'s current policy', async () => {
    const { component, stopped } = make(SECURITY_ADMIN, { passwordPolicy: STRONG, passwordRecipe: 'Strong', securityQuestionText: 'Pet?' })
    await component.ngOnInit()
    expect(component.passwordPolicyCategory).toBe('custom_password_policy')
    expect(component.passwordPolicyDescription).toBe('Strong')
    expect(component.accountRecoveryQuestion).toBe('Pet?')
    expect(stopped).toEqual([7])
  })

  it('a user outside the group (403) is shown no policy', async () => {
    const { component } = make(OUTSIDER, { passwordPolicy: STRONG })
    await expectAsync(component.ngOnInit()).toBeRejected()
    expect(component.passwordPolicyCategory).toBeUndefined()
  })

  it('ADMIT: a save by a form manager writes the group\'s app-config.json, keeping its other settings', async () => {
    const { component, posted } = make(SECURITY_ADMIN, { homeUrl: 'dashboard', passwordPolicy: '' })
    await component.ngOnInit()
    component.passwordPolicyCategory = 'custom_password_policy'
    component.passwordPolicyDescription = 'Strong'
    component.accountRecoveryQuestion = 'Pet?'
    await component.submit()
    expect(posted.length).toBe(1)
    expect(posted[0].url).toBe('/editor/file/save')
    expect(posted[0].body.groupId).toBe(GROUP)
    expect(posted[0].body.filePath).toBe('./app-config.json')
    const saved = JSON.parse(posted[0].body.fileContents)
    expect(saved.homeUrl).toBe('dashboard')
    expect(saved.passwordPolicy).toBe(STRONG)
    expect(saved.passwordRecipe).toBe('Strong')
    expect(saved.noPassword).toBe(false)
  })

  it('a refused save (403, no can_manage_forms) is not reported as done', async () => {
    const { component, posted, stopped } = make(MEMBER_WITHOUT_FORMS, { passwordPolicy: '' })
    await component.ngOnInit()
    component.passwordPolicyCategory = 'no_password'
    await component.submit()
    expect(posted.length).toBe(1)
    // The refusal is on the screen and the spinner is gone (ngOnInit's stop, then submit's).
    expect(component.validationError).toBe('Could not save the password policy.')
    expect(component.statusMessage).toBe('')
    expect(stopped).toEqual([7, 7])
  })
})
