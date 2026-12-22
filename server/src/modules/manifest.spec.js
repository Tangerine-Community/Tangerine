/**
 * Every module has a manifest the loader reads with a plain fs read, without requiring the module (container paths).
 * A module with no manifest.json loads as a `legacy` manifest rather than erroring.
 */

const path = require('path')
const { readManifest, manifestsFor, resolveHomeUrl, collectSections, listAvailableManifests, collectPermissions } = require('./manifest.js')

const MODULES_DIR = __dirname

describe('module manifest loader', () => {

  it('reads a real manifest.json and stamps its id', () => {
    const m = readManifest('csv', MODULES_DIR)
    expect(m.id).toBe('csv')
    expect(m.legacy).toBeFalsy()
    expect(m.type).toBeDefined()
  })

  it('falls back to a legacy manifest when a module has none', () => {
    const m = readManifest('sync', MODULES_DIR)
    expect(m.id).toBe('sync')
    expect(m.legacy).toBe(true)
  })

  it('maps a name list to manifests in order', () => {
    const list = manifestsFor(['csv', 'sync'], MODULES_DIR)
    expect(list.map(m => m.id)).toEqual(['csv', 'sync'])
  })

  it('forces id to the folder name even if manifest.json disagrees', () => {
    // the folder is the identity; a manifest cannot rename itself onto another module
    const m = readManifest('csv', MODULES_DIR)
    expect(m.id).toBe('csv')
  })
})

describe('resolveHomeUrl -- the app landing, declared per group by a manifest', () => {
  // A pure fn of THIS group's manifests. The caller supplies the list, so it is per-group by
  // construction: today the instance set, later the group's own enabled set (substrate D).

  it('falls back to the default when no manifest declares one', () => {
    expect(resolveHomeUrl([{ id: 'roster' }, { id: 'csv' }])).toBe('case-management')
  })

  it('uses the single declared homeUrl', () => {
    expect(resolveHomeUrl([{ id: 'roster' }, { id: 'case', homeUrl: 'case-home' }])).toBe('case-home')
  })

  it('highest priority wins when two declare', () => {
    const manifests = [
      { id: 'case', homeUrl: 'case-home', priority: 1 },
      { id: 'class', homeUrl: 'dashboard', priority: 5 }
    ]
    expect(resolveHomeUrl(manifests)).toBe('dashboard')
  })

  it('tie on priority keeps enable order (first wins)', () => {
    const manifests = [
      { id: 'case', homeUrl: 'case-home' },
      { id: 'class', homeUrl: 'dashboard' }
    ]
    expect(resolveHomeUrl(manifests)).toBe('case-home')
  })

  it('honors a caller-supplied default', () => {
    expect(resolveHomeUrl([{ id: 'roster' }], 'dashboard')).toBe('dashboard')
  })
})

describe('collectSections -- where each enabled module puts its menus', () => {
  // Folds every manifest's `sections` into { slot: [entries] } so the editor and client render menus
  // from what modules DECLARE, never from a hardcoded includes('case'). Each entry carries its owner.

  it('returns an empty map when nothing declares sections', () => {
    expect(collectSections([{ id: 'csv' }, { id: 'sync' }])).toEqual({})
  })

  it('groups real roster sections by slot and stamps the owner', () => {
    const out = collectSections([readManifest('roster', MODULES_DIR)])
    // Roster surfaces a single Data card under the Modules group (nothing is configurable, so no
    // Configure card). It carries the module-declared link (to the module's own served UI) and the
    // permission that gates it.
    expect(out.configure).toBeUndefined()
    expect(out.data).toEqual([
      { moduleId: 'roster', group: 'Modules', label: 'Roster', link: '/editor-modules/{groupId}/roster/index.html', permission: 'can_view_roster' }
    ])
  })

  it('collects two modules into the same slot, priority desc then enable order', () => {
    const manifests = [
      { id: 'a', sections: [{ slot: 'data', label: 'A' }] },
      { id: 'b', sections: [{ slot: 'data', label: 'B', priority: 9 }] },
      { id: 'c', sections: [{ slot: 'data', label: 'C' }] }
    ]
    expect(collectSections(manifests).data.map(e => e.moduleId)).toEqual(['b', 'a', 'c'])
  })

  it('ignores a legacy module with no sections', () => {
    expect(collectSections([{ id: 'x', legacy: true }])).toEqual({})
  })
})

describe('collectPermissions -- permissions a module INTRODUCES, from its own manifest', () => {
  it('includes the roster module\'s declared group permissions', () => {
    const perms = collectPermissions(MODULES_DIR)
    expect(perms.group).toEqual(expect.arrayContaining(['can_view_roster', 'can_import_roster']))
  })

  it('does not invent sitewide permissions no module declares', () => {
    const perms = collectPermissions(MODULES_DIR)
    // csv/case/mysql-js/roster declare no sitewide perms today; if one adds some this updates.
    expect(perms.sitewide).toEqual([])
  })

  it('limited to a list of module ids, returns only what those modules declare', () => {
    expect(collectPermissions(MODULES_DIR, ['xlsform']).group).toEqual(['can_import_export_forms'])
    expect(collectPermissions(MODULES_DIR, []).group).toEqual([])
  })
})

describe('listAvailableManifests -- installable modules (have a manifest)', () => {
  it('includes the modules that shipped a manifest and omits legacy folders', () => {
    const ids = listAvailableManifests(MODULES_DIR).map(m => m.id)
    expect(ids).toEqual(expect.arrayContaining(['csv', 'roster']))
    expect(ids).not.toContain('logstash') // no manifest.json -> legacy -> omitted
  })

  it('omits a listable:false module from the catalogue (case is on by content, not hand-toggled)', () => {
    const ids = listAvailableManifests(MODULES_DIR).map(m => m.id)
    expect(ids).not.toContain('case')
    // still a real, readable manifest -- just off the admin list
    expect(readManifest('case', MODULES_DIR).listable).toBe(false)
  })
})
