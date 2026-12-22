import { ClassFormService } from './class-form.service'
import { TeachApiService } from './teach-api.service'

/**
 * ClassFormService.userDB and TeachApiService.enabledClassesCache belong to the user who
 * filled them; a different signed-in user must refill them.
 */
describe('user switch on a shared tablet', () => {

  function fakeUsers (start: string) {
    const users: any = {
      who: start,
      opened: [] as string[],
      getCurrentUser: () => users.who,
      getUserDatabase: async () => { users.opened.push(users.who); return { name: users.who } }
    }
    return users
  }

  it('ClassFormService opens the new user database after a switch', async () => {
    const users = fakeUsers('amber')
    const classForm: any = new ClassFormService(users)
    await classForm.initUserDB()
    expect(classForm.userDB.name).toBe('amber')
    users.who = 'ana'
    await classForm.initUserDB()
    expect(classForm.userDB.name).toBe('ana')
  })

  // Admit: the same user keeps the cached database (no reopen per call).
  it('ClassFormService keeps the database while the same user stays signed in', async () => {
    const users = fakeUsers('amber')
    const classForm: any = new ClassFormService(users)
    await classForm.initUserDB()
    await classForm.initUserDB()
    expect(users.opened).toEqual(['amber'])
  })

  it('TeachApiService reloads the class list after a switch, and not before', async () => {
    const users = fakeUsers('amber')
    const classForm: any = new ClassFormService(users)
    let loads = 0
    const dashboard: any = { getEnabledClasses: async () => { loads++; return [{ id: users.who }] } }
    const api: any = new TeachApiService(dashboard, classForm, null, null, null, null, null)
    expect((await api.ensureEnabledClasses())[0].id).toBe('amber')
    expect((await api.ensureEnabledClasses())[0].id).toBe('amber')
    expect(loads).toBe(1)
    users.who = 'ana'
    expect((await api.ensureEnabledClasses())[0].id).toBe('ana')
    expect(loads).toBe(2)
  })
})
