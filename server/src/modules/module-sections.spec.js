/**
 * Module menu cards in the editor: one card per `sections` entry of each module the group runs, filtered by slot.
 * `moduleSectionsFor` is the shared mapping; component wiring is checked by reading the templates (editor Karma does not run in CI).
 */
const fs = require('fs')
const path = require('path')
const { moduleSectionsFor, moduleHostTitle } = require('../../../editor/src/app/groups/module-sections.ts')

const EDITOR = path.join(__dirname, '..', '..', '..', 'editor', 'src', 'app', 'groups')
const read = (rel) => fs.readFileSync(path.join(EDITOR, rel), 'utf8')
const G = 'group-abc'

const manifests = [
  { id: 'roster', sections: [{ slot: 'data', group: 'Modules', label: 'Roster', link: '/editor-modules/{groupId}/roster/index.html', permission: 'can_view_roster' }] },
  { id: 'form-sharing', sections: [{ slot: 'author', label: 'Form Library', icon: 'local_library', link: '/editor-modules/{groupId}/form-sharing/index.html', permission: 'can_view_shared_forms' }] },
  { id: 'tool', sections: [{ slot: 'configure', label: 'Tool', link: '/x/{groupId}', permission: 'p' }] },
  { id: 'bare' }
]

describe('moduleSectionsFor', () => {
  it('keeps only the asked slot, with the group filled into the link (the Data page as it was)', () => {
    expect(moduleSectionsFor(manifests, 'data', G)).toEqual([{
      moduleId: 'roster', label: 'Roster', group: 'Modules', href: `/editor-modules/${G}/roster/index.html`,
      permission: 'can_view_roster', icon: 'extension'
    }])
  })

  it('reads the author slot, and the icon the module names', () => {
    expect(moduleSectionsFor(manifests, 'author', G)).toEqual([{
      moduleId: 'form-sharing', label: 'Form Library', group: undefined, href: `/editor-modules/${G}/form-sharing/index.html`,
      permission: 'can_view_shared_forms', icon: 'local_library'
    }])
  })

  it('reads the configure slot', () => {
    expect(moduleSectionsFor(manifests, 'configure', G).map(s => s.moduleId)).toEqual(['tool'])
  })

  it('gives no cards for no manifests (the modules call failed)', () => {
    expect(moduleSectionsFor(null, 'data', G)).toEqual([])
    expect(moduleSectionsFor(undefined, 'author', G)).toEqual([])
  })
})

describe('moduleHostTitle', () => {
  it('uses the module screen\'s own <title>', () => {
    expect(moduleHostTitle('Form Library', 'form-sharing')).toBe('Form Library')
  })
  it('falls back to the module id, capitalised, when the screen has no title', () => {
    expect(moduleHostTitle('', 'roster')).toBe('Roster')
    expect(moduleHostTitle(undefined, 'roster')).toBe('Roster')
  })
})

describe('editor pages use the one mapping', () => {
  for (const [page, slot] of [['group-data/group-data', 'data'], ['group-configure/group-configure', 'configure'], ['group-author/group-author', 'author']]) {
    it(`${page} builds its cards from slot '${slot}' and shows each card's icon behind its permission`, () => {
      expect(read(`${page}.component.ts`)).toMatch(new RegExp(`moduleSectionsFor\\(manifests, '${slot}', this\\.groupId\\)`))
      const html = read(`${page}.component.html`)
      expect(html).toMatch(/\*ngFor="let section of moduleSections"/)
      expect(html).toMatch(/permission:section\.permission/)
      expect(html).toMatch(/\{\{\s*section\.icon\s*\}\}/)
      // The card opens the module under its own page, so the breadcrumb and side menu (both read the
      // section from the URL) say Author / Data / Configure -- not "Modules", which is no page.
      expect(html).toMatch(new RegExp(`\\[routerLink\\]="\\['/groups', groupId, '${slot}', 'modules', section\\.moduleId\\]"`))
    })
  }

  it('the router hosts a module under each page, and keeps the old /modules/:moduleId address', () => {
    const routing = read('groups-routing.module.ts')
    for (const slot of ['data', 'configure', 'author']) {
      expect(routing).toMatch(new RegExp(`\\{ path: 'groups/:groupId/${slot}/modules/:moduleId', component: ModuleHostComponent, canActivate: \\[LoginGuard\\] \\}`))
    }
    expect(routing).toMatch(/\{ path: 'groups\/:groupId\/modules\/:moduleId', component: ModuleHostComponent, canActivate: \[LoginGuard\] \}/)
  })

  it('the module host titles the page from the screen\'s <title>', () => {
    expect(read('module-host/module-host.component.ts')).toMatch(/this\.title = moduleHostTitle\(doc\.title, moduleId\)/)
  })
})

describe('form-sharing is the Form Library, under Author', () => {
  const MOD = path.join(__dirname, 'form-sharing')
  const manifest = JSON.parse(fs.readFileSync(path.join(MOD, 'manifest.json'), 'utf8'))

  it('declares one Author card, Form Library, with a library icon, and no Data card', () => {
    expect(manifest.sections).toEqual([{
      slot: 'author', label: 'Form Library', icon: 'local_library',
      link: '/editor-modules/{groupId}/form-sharing/index.html', permission: 'can_view_shared_forms'
    }])
  })

  it('its screen is titled Form Library', () => {
    const html = fs.readFileSync(path.join(MOD, 'ui', 'index.html'), 'utf8')
    expect(html).toMatch(/<title>Form Library<\/title>/)
    expect(html).not.toMatch(/<h1>/)
    expect(html).not.toMatch(/Shared forms/)
  })
})
