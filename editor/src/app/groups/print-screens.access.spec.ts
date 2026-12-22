import * as XLSX from 'xlsx'
import { PrintFormAsTableComponent } from './print-form-as-table/print-form-as-table.component'
import { PrintStimuliScreenComponent } from './print-stimuli-screen/print-stimuli-screen.component'
import { NgTangyFormEditorComponent } from '../ng-tangy-form-editor/ng-tangy-form-editor/ng-tangy-form-editor.component'

/**
 * The print screens, loading a real form through the real tangy-form element, for a group member and
 * for an outsider (403). Form logic (hooks, show-if, scripts) must be printed as text and never run.
 */
const GROUP = 'group-sunrise'
const FORM = 'form-9'
const FORM_HTML = `
<tangy-form id="${FORM}" title="Reading" on-change="window.__printRan = 'form-hook'">
  <tangy-form-item id="s1" title="Section one" on-open="window.__printRan = 'section-hook'">
    <template>
      <tangy-input name="q1" label="Child name" required></tangy-input>
      <tangy-radio-buttons name="q2" label="Can read?" show-if="getValue('q1')">
        <option value="1">Yes</option>
        <option value="0">No</option>
      </tangy-radio-buttons>
      <tangy-location name="school" show-levels="county"></tangy-location>
      <script>window.__printRan = 'script'</script>
    </template>
  </tangy-form-item>
  <tangy-form-item id="s2" title="Letters">
    <template>
      <tangy-timed name="letters" columns="2">
        <option value="a">a</option><option value="b">b</option><option value="c">c</option>
      </tangy-timed>
    </template>
  </tangy-form-item>
</tangy-form>`
const LOCATION_LIST = {
  id: 'location-list', name: 'Counties', locationsLevels: ['county'],
  locations: { c1: { id: 'c1', label: 'Nairobi', level: 'county', children: {} } },
}

type Persona = 'member' | 'outsider'
const refused = () => Promise.reject({ status: 403 })

/** Answers the way the server does: every group read is belongsToGroup, so an outsider gets 403. */
function server (persona: Persona) {
  const ok = <T>(v: T) => persona === 'member' ? Promise.resolve(v) : refused()
  const got: string[] = []
  const http: any = {
    get: (url: string, options: any = {}) => {
      got.push(url)
      const body = url.endsWith('forms.json') ? [{ id: FORM, title: 'Reading', src: `./assets/${FORM}/form.html` }]
        : url.endsWith('form.html') ? FORM_HTML : undefined
      // Like HttpClient: `observe: 'response'` answers the whole response, with the X-File-Version header.
      const answer = options.observe === 'response'
        ? { body, headers: { get: (name: string) => name === 'X-File-Version' ? '1' : null } }
        : body
      return { toPromise: () => body === undefined ? Promise.reject({ status: 404 }) : ok(answer) }
    },
  }
  return {
    got, http,
    groupsService: <any>{
      getGroupInfo: (id: string) => ok({ _id: id, label: 'Sunrise Schools' }),
      getLocationLists: () => ok([LOCATION_LIST]),
    },
    formsService: <any>{ getFormsInfo: () => ok([{ id: FORM, title: 'Reading' }]) },
  }
}

const route: any = (params: any) => ({ snapshot: { paramMap: { get: (k: string) => params[k] || null } } })
const ticks = async (n = 10) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r)) } }

let host: HTMLElement
beforeEach(() => {
  delete (<any>window).__printRan
  host = document.createElement('div')
  document.body.appendChild(host)
})
afterEach(() => host.remove())

describe('Print Metadata and its Data Dictionary download', () => {
  async function open (persona: Persona) {
    const s = server(persona)
    const c = new PrintFormAsTableComponent(route({ groupId: GROUP, formId: FORM }), s.http, s.formsService, <any>{}, s.groupsService)
    c.container = { nativeElement: host }
    return { c, ...s }
  }

  it('ADMIT: a member gets one row per question, with its options, and the form and section hooks as text', async () => {
    const { c, got } = await open('member')
    await c.ngOnInit()
    expect(got).toEqual([`/editor/${GROUP}/content/${FORM}/form.html`])
    expect(c.formMetadata).toEqual({ groupLabel: 'Sunrise Schools', groupId: GROUP, title: 'Reading', id: FORM })
    expect(c.formsArray.map((r: any) => [r.sectionId, r.name])).toEqual([['s1', 'q1'], ['s1', 'q2'], ['s1', 'school'], ['s2', 'letters']])
    expect(c.formsArray.find((r: any) => r.name === 'q1').label).toBe('Child name')
    const q2 = c.formsArray.find((r: any) => r.name === 'q2')
    expect(q2.inputType).toBe('single')
    expect(q2.options).toContain('1 "Yes"')
    expect(q2.options).toContain('0 "No"')
    expect(c.formsArray.find((r: any) => r.name === 'q1').required).toBe(true)
    expect(c.onChange).toBe("window.__printRan = 'form-hook'")
    expect(JSON.stringify(c.sectionHooksArray)).toContain("window.__printRan = 'section-hook'")
    await ticks()
    expect((<any>window).__printRan).toBeUndefined()
  })

  it('ADMIT: the Data Dictionary holds those rows, the form metadata and the hooks, named after the form', async () => {
    const { c } = await open('member')
    await c.ngOnInit()
    const sheets: any[] = []
    spyOn(XLSX.utils, 'json_to_sheet').and.callFake(((rows: any) => { sheets.push(rows); return XLSX.utils.aoa_to_sheet([[]]) }) as any)
    await c.export()
    const [inputs, metadata, formHooks, sectionHooks] = sheets
    expect(inputs.map((r: any) => r.name)).toEqual(['q1', 'q2', 'school', 'letters'])
    expect(metadata).toContain(['groupLabel', 'Sunrise Schools'])
    expect(metadata).toContain(['id', FORM])
    expect(formHooks[0].onChange).toBe("window.__printRan = 'form-hook'")
    expect(JSON.stringify(sectionHooks)).toContain('section-hook')
    expect(c.isExporting).toBe(false)
  })

  it('a user outside the group (403) gets no printout and no data dictionary', async () => {
    const { c, got } = await open('outsider')
    await expectAsync(c.ngOnInit()).toBeRejected()
    expect(c.formsArray).toBeUndefined()
    expect(host.innerHTML).toBe('')
    expect(got).toEqual([])
  })
})

describe('Print Form Stimuli', () => {
  function open (persona: Persona) {
    const s = server(persona)
    const c = new PrintStimuliScreenComponent(route({ groupId: GROUP, formId: FORM }), s.http, s.formsService, s.groupsService)
    c.container = { nativeElement: host }
    return { c, ...s }
  }

  it('ADMIT: a member gets every grid, split into rows of its column count', async () => {
    const { c } = open('member')
    await c.ngOnInit()
    const grids = c.meta.items.flatMap((s: any) => s.inputs).filter((i: any) => i.gridItem)
    expect(grids.map((g: any) => g.name)).toEqual(['letters'])
    expect(grids[0].gridParts.map((row: any[]) => row.map(o => o.value))).toEqual([['a', 'b'], ['c']])
    await ticks()
    expect((<any>window).__printRan).toBeUndefined()
  })

  it('a user outside the group (403) gets no stimuli', async () => {
    const { c } = open('outsider')
    await expectAsync(c.ngOnInit()).toBeRejected()
    expect(c.meta).toBeUndefined()
    expect(host.innerHTML).toBe('')
  })
})

describe('Print Content', () => {
  const hashBefore = window.location.hash
  afterEach(() => { window.location.hash = hashBefore })

  function open (persona: Persona) {
    window.location.hash = `#/tangy-form-editor/${GROUP}/${FORM}/print`
    const s = server(persona)
    const presence: any = { start: jasmine.createSpy('start'), stop () {}, presence$: { subscribe: () => ({ unsubscribe () {} }) } }
    const appConfigService: any = { getAppConfig: (g: string) => persona === 'member' && g === GROUP ? Promise.resolve({}) : refused() }
    const serverConfig: any = { getServerConfig: async () => ({ enabledModules: [] }) }
    const c = new NgTangyFormEditorComponent(route({ formId: FORM, print: 'print' }), <any>{}, s.http, appConfigService, serverConfig, s.groupsService, presence, <any>{})
    c.container = { nativeElement: host }
    return { c, presence, ...s }
  }

  it('ADMIT: a member gets the paper form with each question\'s logic written beside it', async () => {
    const { c, got, presence } = open('member')
    await c.ngOnInit()
    expect(c.groupId).toBe(GROUP)
    expect(got).toEqual(['./assets/forms.json', `./assets/${FORM}/form.html`])
    expect(host.querySelector('tangy-form')).not.toBeNull()
    // Each tangy-form-item takes its <template> out of the page as it upgrades and keeps it as
    // .template, rendering the section from there; read the notes from what the sections hold.
    const sections = Array.from(host.querySelectorAll('tangy-form-item')).map((i: any) => i.template).join('')
    const page = new DOMParser().parseFromString(sections, 'text/html')
    const notes = Array.from(page.querySelectorAll('.tangy-print-logic')).map(n => n.textContent)
    expect(notes.some(t => t.includes('Variable name: q1') && t.includes('required'))).toBe(true)
    expect(notes.some(t => t.includes('Variable name: q2') && t.includes("getValue('q1')") && t.includes('1 = Yes'))).toBe(true)
    expect(host.querySelector('.tangy-print-logic').textContent).toContain('form-hook')
    expect(presence.start).not.toHaveBeenCalled()
  })

  it('ADMIT: a form with a location question ends with the group\'s location list', async () => {
    const { c } = open('member')
    await c.ngOnInit()
    const extras = host.querySelector('#print-extras').textContent
    expect(extras).toContain('Location List')
    expect(extras).toContain('Nairobi')
  })

  it('prints the logic but never runs it', async () => {
    const { c } = open('member')
    await c.ngOnInit()
    await ticks()
    expect((<any>window).__printRan).toBeUndefined()
    expect(host.querySelector('script')).toBeNull()
  })

  it('a user outside the group (403) gets a blank page, not another group\'s form', async () => {
    const { c } = open('outsider')
    await expectAsync(c.ngOnInit()).toBeRejected()
    expect(host.innerHTML).toBe('')
  })
})

/**
 * "Only form elements" on Print Content (owner request 2026-11-13): a tick shows the questions as the
 * tablet draws them -- every section open, nothing hidden by skip logic -- without the logic notes and
 * the location list. Off each time the screen opens; untick to get the full backup back.
 */
describe('Print Content — Only form elements', () => {
  const hashBefore = window.location.hash
  afterEach(() => { window.location.hash = hashBefore })

  async function open () {
    window.location.hash = `#/tangy-form-editor/${GROUP}/${FORM}/print`
    const s = server('member')
    const presence: any = { start () {}, stop () {}, presence$: { subscribe: () => ({ unsubscribe () {} }) } }
    const appConfigService: any = { getAppConfig: async () => ({}) }
    const serverConfig: any = { getServerConfig: async () => ({ enabledModules: [] }) }
    const c: any = new NgTangyFormEditorComponent(route({ formId: FORM, print: 'print' }), <any>{}, s.http, appConfigService, serverConfig, s.groupsService, presence, <any>{})
    c.container = { nativeElement: host }
    await c.ngOnInit()
    return c
  }
  const sectionsHtml = () => Array.from(host.querySelectorAll('tangy-form-item')).map((i: any) => i.template).join('')

  it('is off when the screen opens: the full backup', async () => {
    const c = await open()
    expect(c.formElementsOnly).toBe(false)
    expect(sectionsHtml()).toContain('tangy-print-logic')
    expect(host.querySelector('#print-extras').textContent).toContain('Nairobi')
  })

  it('ticked: every section and question, drawn with no logic notes and no location list', async () => {
    const c = await open()
    await c.setFormElementsOnly(true)
    expect(c.formElementsOnly).toBe(true)
    expect(host.querySelectorAll('tangy-form-item').length).toBe(2)
    const sections = sectionsHtml()
    expect(sections).toContain('name="q1"')
    expect(sections).toContain('name="q2"')
    expect(sections).toContain('name="letters"')
    expect(sections).toContain('>Yes</option>')
    expect(sections).not.toContain('tangy-print-logic')
    expect(host.querySelector('.tangy-print-logic')).toBeNull()
    expect(host.textContent).not.toContain('Nairobi')
  })

  it('ticked: nothing is hidden by skip logic, and the logic never runs', async () => {
    const c = await open()
    await c.setFormElementsOnly(true)
    expect(sectionsHtml()).not.toContain('show-if')
    await ticks()
    expect((<any>window).__printRan).toBeUndefined()
  })

  it('unticked again: the full backup comes back', async () => {
    const c = await open()
    await c.setFormElementsOnly(true)
    await c.setFormElementsOnly(false)
    expect(sectionsHtml()).toContain('tangy-print-logic')
    expect(host.querySelector('#print-extras').textContent).toContain('Nairobi')
  })
})
