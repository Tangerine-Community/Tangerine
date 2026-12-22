/**
 * A self-assigned scope must be a leaf (a node nothing names as parent, not a depth count), and
 * "not known" must refuse: if the node list fails to load, never treat every node as a leaf.
 * Import '../../../app.module' first: UserService import cycle.
 */
import '../../../app.module'
import { SelfRegistrationComponent } from './self-registration.component'

// Ragged on purpose: 'd2' holds a school with no ward in between, and 's3' is as deep as that
// branch goes. A depth test would get this wrong; a parent test does not.
const NODES = [
  { id: 'r1', level: 'Region', label: 'North', parent: 'root' },
  { id: 'd1', level: 'District', label: 'Kaskazini A', parent: 'r1' },
  { id: 'w1', level: 'Ward', label: 'Kijito', parent: 'd1' },
  { id: 's1', level: 'School', label: 'Kijito Primary', parent: 'w1' },
  { id: 'd2', level: 'District', label: 'Kaskazini B', parent: 'r1' },
  { id: 's3', level: 'School', label: 'Solo Primary', parent: 'd2' }
]

function makeComponent(options: { treeLoaded?: boolean } = {}): any {
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const userService: any = { getUserAccount: async () => ({ userUUID: 'profile-1' }) }
  const improvedCredentialService: any = {}
  const syncingService: any = { push: async () => true, sync: async () => true }
  const component: any = new SelfRegistrationComponent(
    router, userService, {} as any, {} as any,
    improvedCredentialService, syncingService,
    { getAppConfig: async () => ({}) } as any
  )
  component.config = {}
  component.requiresLocation = true
  component.levels = ['Region', 'District', 'Ward', 'School']
  // `null` is what the component holds before the flat list arrives, and after it fails.
  component.parentsWithChildren = options.treeLoaded === false
    ? null
    : new Set(NODES.filter(n => n.parent).map(n => n.parent))
  return component
}

const pathTo = (...ids: string[]) => ids.map(id => ({ level: 'x', value: id }))

describe('self-registration — a scope entry names one place', () => {

  it('REFUSES a district that still has schools under it', () => {
    const component = makeComponent()
    component.scopeEntries = [{ path: pathTo('r1', 'd1') }]

    expect(component.scopeValid).toBe(false)
  })

  it('REFUSES when the location tree never loaded, however complete the path looks', () => {
    // The fail-open case. Every value is filled in and it still is not known to be a leaf.
    const component = makeComponent({ treeLoaded: false })
    component.scopeEntries = [{ path: pathTo('r1', 'd1', 'w1', 's1') }]

    expect(component.scopeValid).toBe(false)
  })

  it('REFUSES an entry with a gap in it', () => {
    const component = makeComponent()
    component.scopeEntries = [{ path: [{ level: 'Region', value: 'r1' }, { level: 'District', value: '' }] }]

    expect(component.scopeValid).toBe(false)
  })

  it('REFUSES an empty selection', () => {
    const component = makeComponent()
    component.scopeEntries = [{ path: [] }]

    expect(component.scopeValid).toBe(false)
  })

  it('REFUSES when ONE of several entries stops early', () => {
    const component = makeComponent()
    component.scopeEntries = [{ path: pathTo('r1', 'd1', 'w1', 's1') }, { path: pathTo('r1', 'd2') }]

    expect(component.scopeValid).toBe(false)
  })

  // --- ADMIT CASES. A rule that refused everything would pass every test above. ---

  it('accepts a school at the bottom of the deep branch', () => {
    const component = makeComponent()
    component.scopeEntries = [{ path: pathTo('r1', 'd1', 'w1', 's1') }]

    expect(component.scopeValid).toBe(true)
  })

  it('accepts a school sitting directly under a district, on the ragged branch', () => {
    // Three levels deep where the other branch is four. Structural, not positional.
    const component = makeComponent()
    component.scopeEntries = [{ path: pathTo('r1', 'd2', 's3') }]

    expect(component.scopeValid).toBe(true)
  })

  it('accepts several complete entries at once', () => {
    const component = makeComponent()
    component.scopeEntries = [{ path: pathTo('r1', 'd1', 'w1', 's1') }, { path: pathTo('r1', 'd2', 's3') }]

    expect(component.scopeValid).toBe(true)
  })

  it('asks for nothing at all in a group with no location list', () => {
    // `loadLocationList` drops the step when there are no levels; validation must not then block.
    const component = makeComponent({ treeLoaded: false })
    component.requiresLocation = false
    component.scopeEntries = [{ path: [] }]

    expect(component.scopeValid).toBe(true)
  })
})
