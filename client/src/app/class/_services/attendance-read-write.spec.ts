import { TeachApiService } from './teach-api.service'
import { DashboardService } from './dashboard.service'

/** getAttendance is a read and must never write or rewrite the stored register; only saveAttendance writes. */
describe('attendance: getAttendance reads, saveAttendance writes', () => {
  const TODAY = '2026-11-24'
  const PAST = '2026-11-03'

  function setup (opts: { stored?: any[], students: string[] }) {
    const store: any = {}
    for (const d of opts.stored || []) { store[d._id] = JSON.parse(JSON.stringify(d)) }
    const saves: any[] = []
    const appConfig = { teachProperties: { studentRegistrationFields: [] } }
    const dashboard: any = {
      appConfigService: { getAppConfig: async () => appConfig },
      getValue: () => undefined,
      getMyStudents: async () => opts.students.map(id => ({ id, doc: {} })),
      generateSearchableId: () => ({ id: 'new-guid', reportDate: TODAY, grade: 'g1' }),
      searchDocs: async (_t: string, _c: any, date: string) =>
        Object.values(store).filter((d: any) => d.reportDate === date).map(doc => ({ doc: JSON.parse(JSON.stringify(doc)) })),
      getDoc: async (id: string) => {
        if (!store[id]) { throw { status: 404 } }
        return JSON.parse(JSON.stringify(store[id]))
      },
      saveDoc: async (doc: any) => {
        saves.push(JSON.parse(JSON.stringify(doc)))
        store[doc._id] = JSON.parse(JSON.stringify(doc))
      }
    }
    dashboard.getAttendanceList = DashboardService.prototype.getAttendanceList.bind(dashboard)
    const api: any = new TeachApiService(dashboard, null, null, { getAppConfig: async () => appConfig } as any, null, null, null)
    api.getClassDoc = async () => ({ metadata: { randomId: 'r1' } })
    api.curriculumObj = async () => ({ name: 'morning', label: 'Morning' })
    api.applyPlacements = async (_c: string, rows: any[]) => rows
    api.stampClassAccess = async () => {}
    return { api, store, saves }
  }

  const reg = (id: string, date: string, rows: Array<[string, boolean]>) =>
    ({ _id: id, type: 'attendance', reportDate: date, attendanceList: rows.map(([sid, absent]) => ({ id: sid, absent })) })

  // core date picker, IMARA attendance.js / mark.js day loop / sessions.js morning read
  it('opening a past register saves nothing, even when a newer learner is missing from it', async () => {
    const { api, saves } = setup({ stored: [reg('p1', PAST, [['a', false]])], students: ['a', 'newkid'] })
    await api.getAttendance('c1', 'morning', PAST)
    expect(saves.length).toBe(0)
  })

  it('a past register does not show a learner who enrolled after it', async () => {
    const { api } = setup({ stored: [reg('p1', PAST, [['a', true]])], students: ['a', 'newkid'] })
    const a = await api.getAttendance('c1', 'morning', PAST)
    expect(a.list.map((r: any) => r.id)).toEqual(['a'])
    expect(a.register.attendanceList.map((r: any) => r.id)).toEqual(['a'])
  })

  // core load(new Date()), IMARA mark.js today
  it('opening today saves nothing', async () => {
    const { api, saves } = setup({ stored: [reg('t1', TODAY, [['a', false]])], students: ['a', 'newkid'] })
    await api.getAttendance('c1', 'morning', TODAY)
    expect(saves.length).toBe(0)
  })

  it('today still shows a learner added after the register started, as present', async () => {
    const { api } = setup({ stored: [reg('t1', TODAY, [['a', true]])], students: ['a', 'newkid'] })
    const a = await api.getAttendance('c1', 'morning', TODAY)
    expect(a.list.map((r: any) => [r.id, r.absent])).toEqual([['a', true], ['newkid', false]])
  })

  // core toggleAttendance: register.attendanceList = list; saveAttendance(register)
  it('the next save of today persists that added learner', async () => {
    const { api, store } = setup({ stored: [reg('t1', TODAY, [['a', false]])], students: ['a', 'newkid'] })
    const a = await api.getAttendance('c1', 'morning', TODAY)
    a.register.attendanceList = a.list
    await api.saveAttendance(a.register)
    expect(store.t1.attendanceList.map((r: any) => r.id)).toEqual(['a', 'newkid'])
  })

  // IMARA mark.js:135/210, sessions.js: `.register` is only an existence test
  it('an existence check answers null with no register and writes nothing', async () => {
    const { api, saves } = setup({ stored: [], students: ['a'] })
    const a = await api.getAttendance('c1', 'morning', PAST)
    expect(a.register).toBeFalsy()
    expect(saves.length).toBe(0)
  })

  // core confirmAttendanceRecord / IMARA begin: builds from list + pending
  it('with no register, lists every current learner unmarked', async () => {
    const { api } = setup({ stored: [], students: ['a', 'b'] })
    const a = await api.getAttendance('c1', 'morning', TODAY)
    expect(a.list.map((r: any) => [r.id, r.absent])).toEqual([['a', null], ['b', null]])
    expect(a.pending.reportDate).toBe(TODAY)
  })

  // core toggleAttendance after a learner left the class
  it('a save keeps the stored row of a learner who has left the class', async () => {
    const { api, store } = setup({ stored: [reg('t1', TODAY, [['a', false], ['left', true]])], students: ['a'] })
    const a = await api.getAttendance('c1', 'morning', TODAY)
    a.list[0].absent = true
    a.register.attendanceList = a.list
    await api.saveAttendance(a.register)
    expect(store.t1.attendanceList.map((r: any) => [r.id, r.absent])).toEqual([['a', true], ['left', true]])
  })

  // Admit: a save still changes what the teacher changed
  it('a save writes the teacher\'s change to a row', async () => {
    const { api, store } = setup({ stored: [reg('t1', TODAY, [['a', false]])], students: ['a'] })
    const a = await api.getAttendance('c1', 'morning', TODAY)
    a.list[0].absent = true
    a.register.attendanceList = a.list
    await api.saveAttendance(a.register)
    expect(store.t1.attendanceList).toEqual([{ id: 'a', absent: true }])
  })

  // Admit: a brand-new register saves its list as given
  it('a new register saves its list as given', async () => {
    const { api, store } = setup({ stored: [], students: ['a'] })
    await api.saveAttendance(reg('n1', TODAY, [['a', true]]))
    expect(store.n1.attendanceList).toEqual([{ id: 'a', absent: true }])
  })
})
