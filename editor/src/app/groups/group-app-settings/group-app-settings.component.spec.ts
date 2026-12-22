import { of, throwError } from 'rxjs'
import { GroupAppSettingsComponent } from './group-app-settings.component'

const SETTINGS = () => ({
  languageCode: 'en',
  uploadUnlockedFormReponses: true,
  goHomeAfterFormSubmit: false,
  kioskMode: false,
  exitClicks: 5,
  hideProfile: false,
  customLoginMarkup: '',
  teachProperties: {
    unitDates: [{ name: 'Term 1', start: '2027-01-04', end: '2027-04-01' }],
    studentLeaveReasons: [{ id: 'transferred', label: 'Transferred' }],
    attendancePrimaryThreshold: 80, attendanceSecondaryThreshold: 70,
    scoringPrimaryThreshold: 70, scoringSecondaryThreshold: 60,
    behaviorPrimaryThreshold: 90, behaviorSecondaryThreshold: 80
  }
})

/**
 * The App settings page sends only the allowed settings. Constructed directly, not through TestBed.
 */
function makeComponent (classEnabled = true, putError: any = null): any {
  const calls: any = { put: [] }
  const http: any = {
    get: () => of({ settings: SETTINGS(), languages: [{ label: 'English', languageCode: 'en' }], classEnabled }),
    put: (url, body) => {
      calls.put.push({ url, body })
      return putError ? throwError({ error: putError }) : of({ settings: body })
    }
  }
  const route: any = { snapshot: { paramMap: { get: () => 'group-1' } } }
  const component: any = new GroupAppSettingsComponent(http, route)
  component.calls = calls
  return component
}

describe('GroupAppSettingsComponent', () => {

  it('loads settings, languages and whether Teach is on', async () => {
    const c = makeComponent()
    await c.ngOnInit()
    expect(c.settings.languageCode).toBe('en')
    expect(c.languages.length).toBe(1)
    expect(c.classEnabled).toBe(true)
    expect(c.ready).toBe(true)
  })

  it('adds and removes a term', async () => {
    const c = makeComponent()
    await c.ngOnInit()
    c.addTerm()
    expect(c.settings.teachProperties.unitDates.length).toBe(2)
    c.removeTerm(0)
    expect(c.settings.teachProperties.unitDates.length).toBe(1)
  })

  it('adds a reason with no id and keeps the id of an existing one', async () => {
    const c = makeComponent()
    await c.ngOnInit()
    c.addReason()
    c.settings.teachProperties.studentLeaveReasons[1].label = 'Not my student'
    await c.save()
    const reasons = c.calls.put[0].body.teachProperties.studentLeaveReasons
    expect(reasons).toEqual([{ id: 'transferred', label: 'Transferred' }, { label: 'Not my student' }])
  })

  it('sends Teach settings only when the class module is on', async () => {
    const on = makeComponent(true)
    await on.ngOnInit()
    await on.save()
    expect(on.calls.put[0].url).toBe('/app/group-1/settings/app')
    expect(on.calls.put[0].body.teachProperties).toBeDefined()

    const off = makeComponent(false)
    await off.ngOnInit()
    await off.save()
    expect(off.calls.put[0].body.teachProperties).toBeUndefined()
    expect(off.calls.put[0].body.kioskMode).toBe(false)
  })

  it('shows which setting the server refused', async () => {
    const c = makeComponent(true, { code: 'INVALID_VALUE', field: 'unitDates' })
    await c.ngOnInit()
    await c.save()
    expect(c.validationError).toContain('unitDates')
    expect(c.statusMessage).toBe('')
  })
})
