import { ElementRef } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { BreadcrumbComponent } from './_components/breadcrumb/breadcrumb.component'
import { HelpLinkComponent } from './_components/help-link/help-link.component'
import { UnsanitizeHtmlPipe } from '../pipes/unsanitize.pipe'
import { GroupsService } from '../groups/services/groups.service'
import { MenuService } from './_services/menu.service'
import { CopyFormComponent } from '../groups/copy-form/copy-form.component'
import { NgTangyFormEditorComponent } from '../ng-tangy-form-editor/ng-tangy-form-editor/ng-tangy-form-editor.component'
import { conflictTemplate } from '../case/components/issue/conflict-template'
import { diffTemplate } from '../case/components/issue/diff-template'
import { IssueComponent } from '../case/components/issue/issue.component'
import { EditIssueComponent } from '../case/components/edit-issue/edit-issue.component'
import { IssueEventType } from '../case/classes/issue.class'
import { GroupDevicesComponent } from '../groups/group-devices/group-devices.component'

/**
 * HTML sinks fed by lower-trust text: breadcrumb, Copy Form group picker, form-editor host attributes.
 * Asserts an inert onerror payload yields no element with an onerror attribute and real content still renders.
 */
const PAYLOAD = `Roster<img id=pwn src=data:, onerror=void(0)>`
const DQ_PAYLOAD = `School A"><img id=pwn src=data:, onerror=void(0)>`
const QUOTE_PAYLOAD = `School A'><img id=pwn src=data:, onerror=void(0)>`

describe('Breadcrumb renders writer-controlled text without running markup', () => {
  let groupLabel = 'School A'

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [BreadcrumbComponent, HelpLinkComponent, UnsanitizeHtmlPipe],
      providers: [
        { provide: GroupsService, useValue: { getGroupInfo: async (id: string) => ({ _id: id, label: groupLabel }) } },
        { provide: MenuService, useValue: { setContext: () => {} } }
      ]
    }).compileComponents()
  })

  afterEach(() => {
    history.replaceState(null, '', location.pathname + location.search)
    groupLabel = 'School A'
  })

  it('drops event handlers from the title (module route parameter)', () => {
    const fixture = TestBed.createComponent(BreadcrumbComponent)
    fixture.componentInstance.title = PAYLOAD
    fixture.detectChanges()
    const h1: HTMLElement = fixture.nativeElement.querySelector('h1')
    expect(h1.querySelector('[onerror]')).toBeNull()
    expect(h1.textContent).toContain('Roster')
  })

  it('still renders a multi-language form title as <t-lang> elements', () => {
    const fixture = TestBed.createComponent(BreadcrumbComponent)
    fixture.componentInstance.title = 'Edit Form: <t-lang en>English</t-lang><t-lang fr>Français</t-lang>'
    fixture.detectChanges()
    const langs = fixture.nativeElement.querySelectorAll('h1 t-lang')
    expect(langs.length).toBe(2)
    expect(langs[0].hasAttribute('en')).toBe(true)
    expect(langs[1].textContent).toBe('Français')
  })

  it('drops event handlers from the group label crumb', async () => {
    groupLabel = PAYLOAD
    history.replaceState(null, '', '#/groups/group-1/forms')
    const fixture = TestBed.createComponent(BreadcrumbComponent)
    fixture.componentInstance.breadcrumbs = [{ label: 'Forms', url: 'forms' }]
    await fixture.whenStable()
    await new Promise(resolve => setTimeout(resolve))
    fixture.detectChanges()
    const crumbs: HTMLElement = fixture.nativeElement.querySelector('#crumbs')
    expect(crumbs.querySelector('[onerror]')).toBeNull()
    expect(crumbs.textContent).toContain('Roster')
    expect(crumbs.textContent).toContain('Forms')
  })
})

describe('Copy Form group picker', () => {
  it('shows a group label as text, never as markup', async () => {
    const select = document.createElement('select')
    const groupsService: any = { getAllGroups: async () => [{ _id: 'g1', label: PAYLOAD }, { _id: 'g2', label: 'School A' }] }
    const component = new CopyFormComponent(groupsService, <any>{})
    component.selectElement = new ElementRef(select)
    await component.ngOnInit()
    expect(select.querySelector('[onerror]')).toBeNull()
    const options = select.querySelectorAll('option')
    expect(options.length).toBe(2)
    expect(options[0].textContent.trim()).toBe(PAYLOAD)
    expect(options[0].value).toBe('g1')
    expect(options[1].textContent.trim()).toBe('School A')
  })
})

describe('Form editor host attributes', () => {
  function render(categories: string, locationListMetadata: string): HTMLElement {
    const containerEl = document.createElement('div')
    const host: any = {
      print: false, containerEl, categories, locationListMetadata,
      serverConfig: {}, formListed: true, saveForm: () => {}, onListedChange: () => {}
    }
    try {
      (<any>NgTangyFormEditorComponent.prototype).renderFormEditor.call(host, '<tangy-form id="f"></tangy-form>')
    } catch (e) {
      // tangy-form-editor may not be registered in Karma, so `.store` is absent. The host HTML is
      // already in place by then, which is all this test reads.
    }
    return containerEl
  }

  it('keeps a quote in location-list metadata inside the attribute', () => {
    const metadata = JSON.stringify([{ id: 'list-1', name: QUOTE_PAYLOAD }])
    const container = render('[]', metadata)
    expect(container.querySelector('[onerror]')).toBeNull()
    expect(container.querySelector('tangy-form-editor').getAttribute('location-lists-metadata')).toBe(metadata)
  })

  it('keeps a quote in categories inside the attribute', () => {
    const categories = JSON.stringify(['one', QUOTE_PAYLOAD])
    const container = render(categories, '[]')
    expect(container.querySelector('[onerror]')).toBeNull()
    expect(container.querySelector('tangy-form-editor').getAttribute('categories')).toBe(categories)
  })
})

/**
 * Issues and device sync logs. Both are written by a tablet (an issue doc pushed through sync, a
 * legacy device's sync status), and both screens open from a direct link even where their menu
 * entry is hidden, so an admin can be sent there.
 */
function rendered(html: string): HTMLElement {
  const div = document.createElement('div')
  div.innerHTML = html
  return div
}

describe('Issue screens render tablet-written fields as text', () => {
  it('conflict table escapes field names and values', () => {
    const div = rendered(conflictTemplate([{ name: PAYLOAD, value: PAYLOAD, oldValue: 'School A' }], false))
    expect(div.querySelector('[onerror]')).toBeNull()
    expect(div.querySelector('table.diff-table')).not.toBeNull()
    expect(div.textContent).toContain(PAYLOAD)
    expect(div.textContent).toContain('School A')
  })

  it('diff table escapes labels and values, and keeps a signature image', () => {
    const signature = 'data:image/png;base64,AAAA" onerror="void(0)'
    const div = rendered(diffTemplate(<any>[
      { name: 'q1', a: { label: PAYLOAD, value: PAYLOAD, tagName: 'TANGY-INPUT' }, b: { value: 'School A', tagName: 'TANGY-INPUT' } },
      { name: 'sig', a: { value: signature, tagName: 'TANGY-SIGNATURE' }, b: { value: '', tagName: 'TANGY-INPUT' } }
    ]))
    expect(div.querySelector('[onerror]')).toBeNull()
    expect(div.textContent).toContain(PAYLOAD)
    expect(div.textContent).toContain('School A')
    const imgs = div.querySelectorAll('img')
    expect(imgs.length).toBe(1)
    expect(imgs[0].getAttribute('src')).toBe(signature)
  })

  it('diff table does not trust a tablet value shaped like the pre-built image', () => {
    const div = rendered(diffTemplate(<any>[
      { name: 'q1', a: { value: { html: PAYLOAD }, tagName: 'TANGY-INPUT' }, b: { value: 'School A', tagName: 'TANGY-INPUT' } }
    ]))
    expect(div.querySelector('[onerror]')).toBeNull()
    expect(div.textContent).toContain('School A')
  })

  it('issue history renders markdown, but not raw HTML or javascript: links', async () => {
    const host: any = {
      issue: { status: 'Open', events: [{ id: 'e1', type: IssueEventType.UpdateMeta, date: 0, userName: 'u',
        data: { label: PAYLOAD, description: '**School A**', comment: '[link](javascript:void(0))' } }] }
    }
    try { await (<any>IssueComponent.prototype).update.call(host) } catch (e) {
      // The rest of update() needs the case services; eventInfos is built before that.
    }
    const div = rendered(host.eventInfos[0].primary)
    expect(div.querySelector('[onerror]')).toBeNull()
    expect(div.textContent).toContain('Roster')
    expect(div.querySelector('strong').textContent).toBe('School A')
    expect(div.querySelector('a[href^="javascript:"]')).toBeNull()
  })

  it('edit issue keeps a quote in the label inside its attribute', async () => {
    const container = document.createElement('div')
    const issue = { _id: 'i1', label: DQ_PAYLOAD, description: 'School A', caseId: 'c1', eventId: 'e', eventFormId: 'f',
      formResponseId: 'r', events: [{ data: {} }] }
    const component = new EditIssueComponent(<any>{}, <any>{}, <any>{ getIssue: async () => issue },
      <any>{ getCurrentUser: async () => 'admin' }, <any>{ getResponse: async () => ({ location: {} }) })
    component.container = new ElementRef(container)
    await component.render('i1')
    expect(container.querySelector('[onerror]')).toBeNull()
    expect(container.querySelector('tangy-input[name="title"]').getAttribute('value')).toBe(DQ_PAYLOAD)
    expect(container.querySelector('tangy-input[name="description"]').getAttribute('value')).toBe('School A')
  })
})

describe('Legacy device sync log', () => {
  // viewSyncLog opens the dialog on a 450 ms timer, so the stub stays in place after each test.

  for (const shape of ['replicationStatus', 'replicationStatuses']) {
    it(`shows ${shape} JSON as text`, async () => {
      const dialog: any = document.createElement('div')
      dialog.open = () => {}
      window['dialog'] = dialog
      const status = { note: PAYLOAD }
      const device = shape === 'replicationStatus' ? { replicationStatus: status } : { replicationStatuses: [status] }
      const component = new GroupDevicesComponent(<any>{}, <any>{}, <any>{}, <any>{}, <any>{ getDevice: async () => device }, <any>{})
      await component.viewSyncLog('d1')
      expect(dialog.querySelector('[onerror]')).toBeNull()
      expect(dialog.textContent).toContain(PAYLOAD)
    })
  }
})
