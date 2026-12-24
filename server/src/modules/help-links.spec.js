const fs = require('fs')
const path = require('path')
const yaml = require('js-yaml')

const ROOT = path.join(__dirname, '..', '..', '..')
const slug = (heading) => heading.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-')

/**
 * Lists files under a directory, skipping node_modules.
 * @param {string} dir absolute directory
 * @param {string} ext file suffix to keep
 * @returns {string[]} absolute paths
 */
function walk (dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (e.name === 'node_modules') return []
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p, ext) : (p.endsWith(ext) ? [p] : [])
  })
}

/**
 * Collects every help id the editor templates and module manifests use.
 * @returns {string[]} distinct ids
 */
function usedHelpIds () {
  const ids = new Set()
  for (const file of walk(path.join(ROOT, 'editor', 'src', 'app'), '.html')) {
    const html = fs.readFileSync(file, 'utf8')
    for (const m of html.matchAll(/\[help\]="'([a-z-]+)'"/g)) ids.add(m[1])
    for (const m of html.matchAll(/<app-help-link help="([a-z-]+)"/g)) ids.add(m[1])
  }
  const modulesDir = path.join(ROOT, 'server', 'src', 'modules')
  for (const dir of fs.readdirSync(modulesDir)) {
    const manifest = path.join(modulesDir, dir, 'manifest.json')
    if (!fs.existsSync(manifest)) continue
    const help = JSON.parse(fs.readFileSync(manifest, 'utf8')).help
    if (help) ids.add(help)
  }
  return [...ids]
}

/**
 * Reads the redirect_maps table of the mkdocs redirects plugin.
 * @returns {Object<string,string>} key help/<id>.md, value path under docs/ with optional #anchor
 */
function redirectMaps () {
  const pythonTag = new yaml.Type('tag:yaml.org,2002:python/', { kind: 'scalar', multi: true, construct: (data) => data })
  const schema = yaml.DEFAULT_SCHEMA.extend([pythonTag])
  const config = yaml.load(fs.readFileSync(path.join(ROOT, 'mkdocs.yml'), 'utf8'), { schema })
  const plugin = (config.plugins || []).find(p => p && typeof p === 'object' && p.redirects)
  return (plugin && plugin.redirects.redirect_maps) || {}
}

describe('editor help links reach a docs page', () => {
  const ids = usedHelpIds()
  const maps = redirectMaps()

  it('finds every help id the editor ships', () => {
    expect(ids.length).toBeGreaterThanOrEqual(17)
  })

  it.each(ids)('help id %s redirects to a page that exists, at a heading that exists', (id) => {
    const target = maps[`help/${id}.md`]
    expect(target).toBeDefined()
    const [file, anchor] = target.split('#')
    const page = path.join(ROOT, 'docs', file)
    expect(fs.existsSync(page)).toBe(true)
    if (anchor) {
      const headings = [...fs.readFileSync(page, 'utf8').matchAll(/^#{2,4} (.+)$/gm)].map(m => slug(m[1].trim()))
      expect(headings).toContain(anchor)
    }
  })

  it.each([
    ['groups/group-deploy/group-deploy', 'release', 'data-collector/deployment.md'],
    ['groups/csv-data-sets/csv-data-sets', 'download-csv', 'editor/getting-started-editor/downloading-your-data.md'],
    ['groups/new-csv-data-set/new-csv-data-set', 'download-csv', 'editor/getting-started-editor/downloading-your-data.md']
  ])('%s title links to help id %s', (component, id, page) => {
    const html = fs.readFileSync(path.join(ROOT, 'editor', 'src', 'app', component + '.component.html'), 'utf8')
    expect(html).toMatch(new RegExp('<app-breadcrumb [^>]*\\[help\\]="\'' + id + '\'"'))
    expect(maps['help/' + id + '.md']).toBe(page)
  })

  it('the Registration card on Sync Setup links to the upload and download tables', () => {
    const html = fs.readFileSync(path.join(ROOT, 'editor', 'src', 'app', 'groups', 'group-sync-setup', 'group-sync-setup.component.html'), 'utf8')
    expect(html).toContain("<mat-card-title>{{'Registration'|translate}}<app-help-link help=\"registration\"></app-help-link></mat-card-title>")
    expect(maps['help/registration.md']).toBe('editor/getting-started-editor/sync-configuration.md#who-can-upload-and-download')
  })

  it('the Help page links to the editor guides, not the old FAQ site', () => {
    const html = fs.readFileSync(path.join(ROOT, 'editor', 'src', 'app', 'support', 'support.component.html'), 'utf8')
    expect(html).toContain('href="https://docs.tangerinecentral.org/editor/"')
    expect(html).not.toContain('zendesk.com/hc')
  })
})
