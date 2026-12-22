// The editor's module menu cards: one per `sections` entry, of each module the group runs
// (GET /api/:groupId/modules), for one page's slot -- 'data', 'configure' or 'author'. The Data,
// Configure and Author pages share this one mapping. Pure, so a server jest spec can run it.

export interface ModuleSection {
  moduleId: string
  label: string
  group?: string
  href: string
  permission: string
  icon: string
}

export function moduleSectionsFor(manifests: Array<any>, slot: string, groupId: string): Array<ModuleSection> {
  const sections: Array<ModuleSection> = []
  for (const manifest of (manifests || [])) {
    for (const section of (manifest.sections || [])) {
      if (section.slot !== slot) continue
      sections.push({
        moduleId: manifest.id,
        label: section.label,
        group: section.group,
        // The module declares the link; the editor fills in this group.
        href: (section.link || '').replace('{groupId}', groupId),
        permission: section.permission,
        // A Material icon name; a module that names none gets the generic one.
        icon: section.icon || 'extension'
      })
    }
  }
  return sections
}

// The module screen's own <title> heads the page; the module id, capitalised, when it has none.
export function moduleHostTitle(htmlTitle: string, moduleId: string): string {
  return htmlTitle || moduleId.charAt(0).toUpperCase() + moduleId.slice(1)
}
