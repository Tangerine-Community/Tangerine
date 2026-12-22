/**
 * Teach never guesses a subject. A class with one subject opens on it; a class with several waits
 * until the teacher taps one, after login and after every class switch.
 * WARNING: import '../app.module' FIRST -- the `UserService` import cycle.
 */
import '../app.module'
import { pickSubject } from './_services/pick-subject'
import { TeachApiService } from './_services/teach-api.service'
import { DashboardComponent } from './dashboard/dashboard.component'
import { ClassHeaderComponent } from './class-header/class-header.component'
import { UserService } from '../shared/_services/user.service'

const SUBJECTS_OF: { [classId: string]: string[] } = {
  c1: ['form-a', 'form-b'],
  c2: ['form-a', 'form-c'],
  solo: ['form-s']
}

/** A variables store; `prefix` stands in for the per-user key scoping. */
function variables (initial: any = {}, prefix = () => '') {
  const store = { ...initial }
  return {
    store,
    get: async (key: string) => (prefix() + key) in store ? store[prefix() + key] : null,
    set: async (key: string, value: any) => { store[prefix() + key] = value }
  }
}

/** The real facade over three classes; only class lookup and curriculum resolution are stubbed. */
function facade (initial: any = {}) {
  const vars = variables(initial)
  const dashboard: any = {
    populateCurrentCurriculums: async (doc: any) => doc.subjects.map((name: string) => ({ name, label: name })),
    annotateWithGroup: async (subject: any) => subject,
    sortByDeclaredOrder: (rows: any[]) => rows
  }
  const service: any = new TeachApiService(dashboard, null, <any>vars, null, null, null, null)
  service.ensureEnabledClasses = async () =>
    Object.keys(SUBJECTS_OF).map(id => ({ id, doc: { _id: id, subjects: SUBJECTS_OF[id] } }))
  return { service, store: vars.store }
}

describe('pickSubject', () => {
  it('keeps a subject the class has', () => {
    expect(pickSubject(['form-a', 'form-b'], 'form-b')).toBe('form-b')
  })
  it('drops a subject the class does not have', () => {
    expect(pickSubject(['form-a', 'form-b'], 'form-c')).toBe('')
  })
  it('does not guess among several subjects', () => {
    expect(pickSubject(['form-a', 'form-b'], null)).toBe('')
  })
  it('takes the only subject of a one-subject class', () => {
    expect(pickSubject(['form-s'], null)).toBe('form-s')
    expect(pickSubject(['form-s'], 'form-c')).toBe('form-s')
  })
  it('has nothing to give a class with no subjects', () => {
    expect(pickSubject([], 'form-a')).toBe('')
  })
})

describe('TeachApiService current subject', () => {
  it('getContext drops a saved subject the current class does not have', async () => {
    const { service } = facade({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-c' })
    expect((await service.getContext()).curriculumId).toBe('')
  })

  it('getContext keeps a saved subject the current class has', async () => {
    const { service } = facade({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-b' })
    expect((await service.getContext()).curriculumId).toBe('form-b')
  })

  it('getContext gives a one-subject class its subject when nothing is saved', async () => {
    const { service } = facade({ 'class-currentClassId': 'solo' })
    expect((await service.getContext()).curriculumId).toBe('form-s')
  })

  it('setCurrentClass to another class clears the subject and subtask, even one both classes share', async () => {
    const { service, store } = facade({
      'class-currentClassId': 'c1', 'class-curriculumId': 'form-a', 'class-currentItemId': 'item-1'
    })
    await service.setCurrentClass('c2')
    expect(store['class-curriculumId']).toBeFalsy()
    expect(store['class-currentItemId']).toBeFalsy()
  })

  it('setCurrentClass to a one-subject class selects that subject', async () => {
    const { service, store } = facade({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-a' })
    await service.setCurrentClass('solo')
    expect(store['class-curriculumId']).toBe('form-s')
  })

  it('setCurrentClass on the same class keeps the subject', async () => {
    const { service, store } = facade({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-b' })
    await service.setCurrentClass('c1')
    expect(store['class-curriculumId']).toBe('form-b')
  })

  it('setCurrentSubject refuses a subject the current class does not have', async () => {
    const { service, store } = facade({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-a' })
    expect(await service.setCurrentSubject('form-c')).toBe(false)
    expect(store['class-curriculumId']).toBeFalsy()
  })

  it('setCurrentSubject accepts a subject the current class has', async () => {
    const { service, store } = facade({ 'class-currentClassId': 'c1' })
    expect(await service.setCurrentSubject('form-b')).toBe(true)
    expect(store['class-curriculumId']).toBe('form-b')
  })
})

describe('class page renders what the facade holds', () => {
  const later = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  /** A dashboard over the real facade; `slowFor` delays that class's roster read. */
  function dashboardOver (initial: any, slowFor = '') {
    const { service, store } = facade(initial)
    Object.assign(service, {
      getCurriculaForms: async (id: string) => id,
      listStudents: async (classId: string) => { if (classId === slowFor) { await later(30) } return [{ id: 's-' + classId }] },
      getResultsByClass: async () => [],
      getAllStudentResults: async (students: any[]) => students,
      getClassTitle: () => ''
    })
    const component: any = new DashboardComponent(service, null, null, <any>{ queryParams: { subscribe: () => {} } }, null)
    component.classUtils = <any>{ createCurriculumFormsList: async (id: string) => [{ id: id + '-1', title: 'one' }] }
    return { component, service, store }
  }

  it('opens with no subject when the class has several and none is chosen', async () => {
    const { component } = dashboardOver({ 'class-currentClassId': 'c1' })
    await component.load()
    expect(component.selectedClass._id).toBe('c1')
    expect(component.curriculum).toBeFalsy()
  })

  it('opens the chosen subject of the class', async () => {
    const { component } = dashboardOver({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-b' })
    await component.load()
    expect(component.curriculum.name).toBe('form-b')
    expect(component.allStudentResults).toEqual([{ id: 's-c1' }])
  })

  it('a slow load overtaken by a newer one does not overwrite it', async () => {
    const { component, service } = dashboardOver({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-a' }, 'c1')
    const first = component.load()
    await later(0)
    await service.setCurrentClass('solo')
    await Promise.all([first, component.load()])
    expect(component.selectedClass._id).toBe('solo')
    expect(component.curriculum.name).toBe('form-s')
    expect(component.allStudentResults).toEqual([{ id: 's-solo' }])
  })

  it('shows the class picker state when the saved class is gone, with no fallback to the first class', async () => {
    const { component } = dashboardOver({ 'class-currentClassId': 'gone', 'class-classIndex': 0 })
    await component.load()
    expect(component.selectedClass).toBeNull()
  })
})

describe('TeachApiService owns the class selection', () => {
  it('getContext waits for a selection in flight', async () => {
    const { service } = facade({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-a' })
    const pending = service.setCurrentClass('solo')
    const ctx = await service.getContext()
    await pending
    expect(ctx.classId).toBe('solo')
    expect(ctx.curriculumId).toBe('form-s')
  })

  it('derives the class index from the class id, not from a stale saved index', async () => {
    const { service } = facade({ 'class-currentClassId': 'c2', 'class-classIndex': 0 })
    expect((await service.getContext()).classIndex).toBe(1)
  })

  it('reads a class saved only by index (tablets before the id was kept)', async () => {
    const { service } = facade({ 'class-classIndex': '2' })
    expect((await service.getContext()).classId).toBe('solo')
  })

  it('selectNewestClass opens the newest class with its only subject', async () => {
    const { service, store } = facade({ 'class-currentClassId': 'c1', 'class-curriculumId': 'form-a', 'class-currentItemId': 'i' })
    await service.selectNewestClass()
    expect(store['class-currentClassId']).toBe('solo')
    expect(store['class-curriculumId']).toBe('form-s')
    expect(store['class-currentItemId']).toBeFalsy()
  })

  it('initExposeVariables reads the selection and writes nothing', async () => {
    const initial = { 'class-currentClassId': 'c2', 'class-classIndex': 0, 'class-curriculumId': 'form-c' }
    const { service, store } = facade(initial)
    const out = await service.initExposeVariables(0, 'form-a')
    expect(out.currentClassId).toBe('c2')
    expect(out.classIndex).toBe(1)
    expect(out.curriculumId).toBe('form-c')
    expect(out.currentClass._id).toBe('c2')
    expect(store).toEqual(initial)
  })
})

describe('class header subject step', () => {
  function header (initial: any = {}) {
    const { service, store } = facade(initial)
    Object.assign(service, {
      getGradeLabel: () => '', getClassLabel: () => '', getField: () => null, getOptions: () => [],
      getGradeId: () => 'g1', listSubtasks: async () => [],
      listClasses: async () => [{ id: 'c1', index: 0 }, { id: 'c2', index: 1 }, { id: 'solo', index: 2 }]
    })
    const component: any = new ClassHeaderComponent(service, null, <any>{ navigate: () => {} }, <any>{})
    component.enabledClasses = Object.keys(SUBJECTS_OF).map(id => ({ id, doc: { _id: id } }))
    component.grades = []
    component.classesInGrade = [{ id: 'c1', index: 0 }, { id: 'c2', index: 1 }, { id: 'solo', index: 2 }]
    return { component, store }
  }

  it('waits on the subject step for a class with several subjects, even one sharing the saved subject', async () => {
    const { component } = header({ 'class-currentClassId': 'c2', 'class-classIndex': 1, 'class-curriculumId': 'form-a' })
    await component.onSelectClass('c1')
    expect(component.wizardStep).toBe('subject')
    expect(component.selectedCurriculumId).toBe('')
  })

  it('enters a one-subject class with its subject chosen', async () => {
    const { component } = header({ 'class-currentClassId': 'c1', 'class-classIndex': 0 })
    await component.onSelectClass('solo')
    expect(component.wizardStep).toBe('done')
    expect(component.selectedCurriculumId).toBe('form-s')
  })

  it('after login holds the subject step for a class with several subjects', async () => {
    const { component } = header({ 'class-currentClassId': 'c1', 'class-classIndex': 0 })
    await component.restoreSelection({})
    expect(component.wizardStep).toBe('subject')
  })

  it('restores the saved class by id when the saved index points elsewhere', async () => {
    const { component } = header({ 'class-currentClassId': 'c2', 'class-classIndex': 0, 'class-curriculumId': 'form-c' })
    await component.restoreSelection({})
    expect(component.selectedClassId).toBe('c2')
    expect(component.selectedCurriculumId).toBe('form-c')
  })

  it('applies the subtask named in the URL', async () => {
    const { component, store } = header({ 'class-currentClassId': 'c1' })
    component.teach.listSubtasks = async () => [{ id: 'item-1' }, { id: 'item-9' }]
    await component.restoreSelection({ classId: 'c1', curriculumId: 'form-b', currentItemId: 'item-9' })
    expect(store['class-currentItemId']).toBe('item-9')
    expect(component.selectedSubtaskId).toBe('item-9')
  })

  it('restores straight into the class when its saved subject is still valid', async () => {
    const { component } = header({ 'class-currentClassId': 'c1', 'class-classIndex': 0, 'class-curriculumId': 'form-b' })
    await component.restoreSelection({})
    expect(component.wizardStep).toBe('done')
    expect(component.selectedCurriculumId).toBe('form-b')
  })
})

describe('login and the saved subject', () => {
  const globals = ['userDb', 'username', 'userProfile', 'userRoles', 'userId']
  let saved: any

  beforeEach(() => { saved = globals.map(name => window[name]) })
  afterEach(() => { globals.forEach((name, i) => { window[name] = saved[i] }) })

  it('clears the subject and subtask of the user signing in, and keeps the class', async () => {
    let current = ''
    const vars = variables({
      'asia::class-currentClassId': 'c1', 'asia::class-curriculumId': 'form-a', 'asia::class-currentItemId': 'item-1'
    }, () => current ? current + '::' : '')
    const service: any = new UserService(
      null, null, <any>{ initialize: async () => {} }, <any>{ getAppConfig: async () => ({}) }, null, null, <any>vars
    )
    Object.assign(service, {
      doesUserExist: async () => true,
      confirmPassword: async () => true,
      belongsToAnotherGroup: async () => false,
      getUserAccount: async () => ({ username: 'asia' }),
      setCurrentUser: async (name: string) => { current = name; return name },
      recordLoginDay: () => {},
      refreshChangedDefaultUserDocs: async () => {},
      getUserDatabase: async () => ({}),
      getCurrentUser: () => current,
      getUserProfile: async () => ({ _id: 'p1' }),
      getRoles: () => []
    })
    expect(await service.login('asia', 'secret12')).toBe(true)
    expect(vars.store['asia::class-curriculumId']).toBeNull()
    expect(vars.store['asia::class-currentItemId']).toBeNull()
    expect(vars.store['asia::class-currentClassId']).toBe('c1')
  })
})
