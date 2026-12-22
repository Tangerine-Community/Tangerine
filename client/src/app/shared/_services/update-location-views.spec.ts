/**
 * The location-view fix reaches existing tablets only via an `updates.ts` entry flagged `requiresViewsUpdate`.
 * `import '../../app.module'` FIRST: UserService import cycle.
 */
import '../../app.module'
import { UpdateService } from './update.service'
import { updates } from '../../core/update/update/updates'

const MARKERS = ['ran-update-v3.50.3-location-views', 'ran-update-v3.50.3-incomplete-view']

function serviceAt(atUpdateIndex: number) {
  const vars: any = { atUpdateIndex }
  const variableService: any = {
    get: async (key: string) => vars[key],
    set: async (key: string, value: any) => { vars[key] = value }
  }
  const userService: any = { updateAllDefaultUserDocs: jasmine.createSpy('updateAllDefaultUserDocs').and.returnValue(Promise.resolve()) }
  const service: any = new UpdateService(userService, variableService, {} as any, {} as any, {} as any)
  service.sleep = async () => true
  return { service, userService, vars }
}

// The entry whose script records MARKER. Found by running scripts newest-first: the compiled async
// script hides its body from `String(fn)`, so its text cannot be searched.
async function indexOfViewsUpdate(MARKER: string): Promise<number> {
  for (let i = updates.length - 1; i >= 0; i--) {
    const vars: any = {}
    const variableService: any = { get: async (key: string) => vars[key], set: async (key: string, value: any) => { vars[key] = value } }
    // Older scripts expect a real database and may never settle on a stub; give each a short leash.
    const run = Promise.resolve().then(() => updates[i].script({}, {}, {} as any, variableService, {} as any, { next: () => {} } as any))
    try { await Promise.race([run, new Promise(resolve => setTimeout(resolve, 50))]) } catch (e) { continue }
    if (vars[MARKER]) { return i }
  }
  return -1
}

MARKERS.forEach(MARKER => describe(`updates — ${MARKER} reaches an already-installed tablet`, () => {

  let index = -1
  beforeAll(async () => { index = await indexOfViewsUpdate(MARKER) })

  it('has an update entry', () => {
    expect(index).toBeGreaterThan(-1)
  })

  it('a tablet one step behind it rewrites its default design docs', async () => {
    const { service, userService } = serviceAt(index - 1)
    await service.sp1_processUpdatesForUser({}, {})
    expect(userService.updateAllDefaultUserDocs).toHaveBeenCalled()
  })
}))

// Owner 2026-11-25: updates run PER USER. sp1 kept ONE device-wide atUpdateIndex: the first user's
// pass moved it to the end, so every other account on the tablet re-ran only the last update and
// skipped the rest.
describe('sp1 updates — every account on the tablet gets every pending update', () => {
  const fake = (i: number, ran: string[]) => ({ script: async (userDb: any) => { ran.push(`${userDb.name}:${i}`) } })
  let saved: any[]
  beforeEach(() => { saved = updates.slice() })
  afterEach(() => { updates.length = 0; saved.forEach(u => updates.push(u)) })

  function tablet(vars: any, ran: string[]) {
    updates.length = 0
    ;[0, 1, 2].forEach(i => updates.push(fake(i, ran) as any))
    const variableService: any = { get: async (k: string) => vars[k], set: async (k: string, v: any) => { vars[k] = v } }
    const userService: any = {
      getAllUsers: async () => [{ _id: 'acc-a', username: 'a' }, { _id: 'acc-b', username: 'b' }],
      getUsernames: async () => ['a', 'b'],
      getUserDatabase: async (username: string) => ({ db: { name: username } }),
      updateAllDefaultUserDocs: async () => {}
    }
    const service: any = new UpdateService(userService, variableService, { getAppConfig: async () => ({}) } as any, {} as any, {} as any)
    service.sleep = async () => true
    return service
  }

  it('two accounts behind the same device index each run updates 1 and 2', async () => {
    const ran: string[] = []
    const service = tablet({ atUpdateIndex: 0 }, ran)
    await service.sp1_processUpdates()
    expect(ran.filter(r => r.startsWith('a:'))).toEqual(['a:1', 'a:2'])
    expect(ran.filter(r => r.startsWith('b:'))).toEqual(['b:1', 'b:2'])
  })

  it('an account already up to date runs nothing; the one behind catches up', async () => {
    const ran: string[] = []
    const vars = { atUpdateIndex: 2, 'atUpdateIndex-acc-a': 2, 'atUpdateIndex-acc-b': 0 }
    const service = tablet(vars, ran)
    expect(await service.sp1_updateRequired()).toBe(true)
    await service.sp1_processUpdates()
    expect(ran).toEqual(['b:1', 'b:2'])
    expect(await service.sp1_updateRequired()).toBe(false)
  })
})
