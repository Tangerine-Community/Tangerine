const fs = require('fs')
const path = require('path')

const editorRoot = path.join(__dirname, '..', '..', '..', 'editor', 'src')
const template = fs.readFileSync(
  path.join(editorRoot, 'app', 'groups', 'group-improved-devices', 'group-improved-devices.component.html'),
  'utf-8'
)

describe('Export CSV button on the improved devices screen', () => {
  it('links to the export route for the group on screen', () => {
    expect(template).toContain('/improved-devices/export.csv')
    expect(template).toMatch(/\/app\/\{\{\s*groupId\s*\}\}\/improved-devices\/export\.csv/)
  })

  it('labels the control with a key every translation file already carries', () => {
    expect(template).toContain("'Export CSV'|translate")
    // translation.json carries no "Export CSV"; the per-language files that the editor
    // translation specs check are the ones that matter here.
    for (const file of ['translation.ar.json', 'translation.es.json', 'translation.fr.json', 'translation.pt.json', 'translation.sw.json']) {
      const content = fs.readFileSync(path.join(editorRoot, 'assets', file), 'utf-8')
      expect(content).toContain('"Export CSV"')
    }
  })

  it('downloads rather than navigating away from the screen', () => {
    const anchor = template.slice(template.indexOf('<a'), template.indexOf('</a>'))
    expect(anchor).toContain('export.csv')
    expect(anchor).toContain('download')
  })
})
