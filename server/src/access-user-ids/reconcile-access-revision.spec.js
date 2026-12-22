// Every reconciler that can REMOVE a teacher from a list reports the removals, so her tablet is rebuilt
// (owner, 2026-11-13). See access-revision.spec.js for the counter itself.
jest.mock('./access-revision', () => {
  const actual = jest.requireActual('./access-revision')
  return Object.assign({}, actual, { noteAccessRemoved: jest.fn(async () => {}) })
})
const { noteAccessRemoved, removedTeachers } = require('./access-revision')
const { reconcileGroup, reconcileClassAccess } = require('./reconcile')
const { reconcileResponseAccess } = require('./reconcile-responses')

const fakeDb = (docs) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    name: 'group-x',
    find: async ({ selector }) => {
      const all = [...store.values()]
      if (selector.type === 'case') return { docs: [] }
      if (selector.rosterStudentCore === true) return { docs: all.filter(d => d.rosterStudentCore === true) }
      if (selector.rosterClass === true) return { docs: all.filter(d => d.rosterClass === true) }
      if (selector.rosterTeacher === true) return { docs: [] }
      if (selector.collection === 'TangyFormResponse') return { docs: all.filter(d => d.collection === 'TangyFormResponse') }
      return { docs: [] }
    },
    put: async (doc) => { store.set(doc._id, doc); return { ok: true } },
    read: id => store.get(id)
  }
}
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }
const enrolled = (id, classId, over = {}) => Object.assign({
  _id: id, rosterStudentCore: true, rosterOwned: true,
  items: [{ inputs: [{ name: 'student_name', value: id }, { name: 'classId', value: classId }] }]
}, over)
const klass = (id, teacherProfileIds, over = {}) => Object.assign({ _id: id, rosterClass: true, teacherProfileIds }, over)
const removedIn = () => removedTeachers(noteAccessRemoved.mock.calls.flatMap(([, drifted]) => drifted)).sort()

beforeEach(() => noteAccessRemoved.mockClear())

describe('the bump comes BEFORE the lists are written', () => {
  it('a failed bump writes no list and fails the pass, so the next pass retries both', async () => {
    noteAccessRemoved.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }))
    const db = fakeDb([klass('class-a', ['stays'], { accessUserIds: ['gone', 'stays'] })])
    await expect(reconcileClassAccess(db, { userTrust: ANYONE, write: true })).rejects.toThrow('down')
    expect(db.read('class-a').accessUserIds).toEqual(['gone', 'stays'])
  })
  it('core lists: a failed bump writes nothing either', async () => {
    noteAccessRemoved.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }))
    const db = fakeDb([enrolled('s1', 'class-b', { accessUserIds: ['old'] }), klass('class-b', ['new'])])
    await expect(reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: async () => [], write: true })).rejects.toThrow('down')
    expect(db.read('s1').accessUserIds).toEqual(['old'])
  })
  it('register lists: a failed bump writes nothing either', async () => {
    noteAccessRemoved.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }))
    const db = fakeDb([
      klass('class-a', ['t1'], { closed: true, accessUserIds: ['t1'] }),
      { _id: 'reg', collection: 'TangyFormResponse', type: 'attendance', classId: 'class-a', form: { id: 'attendance' }, accessUserIds: ['t1'] }
    ])
    await expect(reconcileResponseAccess(db, { userTrust: ANYONE, write: true })).rejects.toThrow('down')
    expect(db.read('reg').accessUserIds).toEqual(['t1'])
  })
  it('ADMIT: a bump that lands is followed by the write', async () => {
    const db = fakeDb([klass('class-a', ['stays'], { accessUserIds: ['gone', 'stays'] })])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('class-a').accessUserIds).toEqual(['stays'])
  })
})

describe('a removal is reported for the teacher who lost the record', () => {
  it('a child MOVED to another class: her old teacher is reported, the new one is not', async () => {
    const db = fakeDb([enrolled('s1', 'class-b', { accessUserIds: ['old'] }), klass('class-b', ['new'])])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: async () => [], write: true })
    expect(removedIn()).toEqual(['old'])
  })

  it('a teacher REMOVED from a class: reported from the class document', async () => {
    const db = fakeDb([klass('class-a', ['stays'], { accessUserIds: ['gone', 'stays'] })])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(removedIn()).toEqual(['gone'])
  })

  it('a class CLOSED: its teacher is reported from the class and from the register', async () => {
    const db = fakeDb([
      klass('class-a', ['t1'], { closed: true, accessUserIds: ['t1'] }),
      { _id: 'reg', collection: 'TangyFormResponse', type: 'attendance', classId: 'class-a', form: { id: 'attendance' }, accessUserIds: ['t1'] }
    ])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(noteAccessRemoved).toHaveBeenCalledTimes(2)
    expect(removedIn()).toEqual(['t1'])
  })

  it('ADMIT: a teacher who only GAINED a child is not reported', async () => {
    const db = fakeDb([enrolled('s1', 'class-a', { accessUserIds: ['t1'] }), klass('class-a', ['t1', 't2'])])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: async () => [], write: true })
    expect(removedIn()).toEqual([])
  })

  it('ADMIT: an ARCHIVED child keeps her list, so nobody is reported', async () => {
    const db = fakeDb([enrolled('s1', 'class-b', { archive: true, archived: true, accessUserIds: ['old'] }), klass('class-b', ['new'])])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: async () => [], write: true })
    expect(removedIn()).toEqual([])
  })

  it('a DRY RUN reports nothing: nothing was removed', async () => {
    const db = fakeDb([enrolled('s1', 'class-b', { accessUserIds: ['old'] }), klass('class-b', ['new'])])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: async () => [] })
    expect(noteAccessRemoved).not.toHaveBeenCalled()
  })
})
