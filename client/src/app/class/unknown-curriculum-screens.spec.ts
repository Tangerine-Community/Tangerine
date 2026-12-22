import './_services/class-form.service'
import { DashboardService } from './_services/dashboard.service'
import { TeachApiService } from './_services/teach-api.service'
import { DashboardComponent } from './dashboard/dashboard.component'
import { AttendanceComponent } from './reports/attendance/attendance.component'

/** A class whose curriculum form is missing from this release still opens on every Teach screen. */
describe('Teach screens with a curriculum missing from the release', () => {

  const formsInfo: any = {
    getFormInfo: async (id: string) => id === 'form-abc' ? { id, title: 'Grade 3 English' } : undefined
  }

  function classWith (...formIds: string[]) {
    return {
      _id: 'c1',
      items: [{ inputs: [{ name: 'curriculum', value: formIds.map(name => ({ name, value: 'on' })) }] }]
    }
  }

  function variables (initial: any = {}) {
    const store = { ...initial }
    return {
      get: async (key: string) => key in store ? store[key] : null,
      set: async (key: string, value: any) => { store[key] = value }
    }
  }

  function dashboardService () {
    return new DashboardService(null, null, formsInfo, <any>variables(), null, null, null)
  }

  /** The real facade over one class; only the class list and the subtask forms are stubbed. */
  function teachOver (cls: any, initial: any = { 'class-currentClassId': 'c1' }) {
    const teach: any = new TeachApiService(dashboardService(), null, <any>variables(initial), null, null, null, null)
    Object.assign(teach, {
      ensureEnabledClasses: async () => [{ id: 'c1', doc: cls }],
      getCurriculaForms: async () => '',
      listStudents: async () => [],
      getResultsByClass: async () => [],
      getAllStudentResults: async () => [],
      getClassTitle: () => ''
    })
    return teach
  }

  function dashboardFor (cls: any) {
    const component = new DashboardComponent(teachOver(cls), null, formsInfo, null, null)
    component.classUtils = <any>{ createCurriculumFormsList: async () => [] }
    return component
  }

  it('class page skips the missing subject and keeps the known one', async () => {
    const component = dashboardFor(classWith('form-gone', 'form-abc'))
    await component.load()
    expect(component.currArray.map(c => c.name)).toEqual(['form-abc'])
    expect(component.curriculum.label).toBe('Grade 3 English')
  })

  it('class page opens with no subject when none of its curricula resolve', async () => {
    const component = dashboardFor(classWith('form-gone'))
    await component.load()
    expect(component.currArray).toEqual([])
    expect(component.curriculum).toBeFalsy()
  })

  it('class picker selects a class whose only curriculum is missing', async () => {
    const vars = await teachOver(classWith('form-gone')).initExposeVariables()
    expect(vars.currentClass._id).toBe('c1')
    expect(vars.curriculumId).toBeFalsy()
  })

  it('attendance report lists only the subjects the release knows', async () => {
    const cls = classWith('form-gone', 'form-abc')
    const teach = teachOver(cls, { 'class-classIndex': '0' })
    const component = new AttendanceComponent(
      <any>{ snapshot: { paramMap: { get: () => 'c1' } } }, null, null, formsInfo, teach,
      <any>{ getAppConfig: async () => ({ teachProperties: { units: [], unitDates: [] } }) },
      <any>variables({ languageCode: 'en', 'class-classIndex': '0' }), null, <any>{ setLocale: () => {} }
    )
    spyOn<any>(component, 'generateSummaryReport').and.returnValue(Promise.resolve(null))
    await component.ngOnInit()
    expect(component.curriculi.map(c => c.name)).toEqual(['form-abc'])
    expect(component.curriculi[0].label).toBe('Grade 3 English')
  })

})
