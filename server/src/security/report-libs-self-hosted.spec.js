/**
 * ECharts and Leaflet for the Data Dashboard and report form are served by the app from a `libs/` folder next to the page
 * (not a CDN: the editor CSP blocks them and tablets may be offline), so one relative URL works in the editor and on the tablet.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', '..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

// The report pages of the content sets tracked in git.
const PAGES = {
  dashboard: 'content-sets/default/editor/index.html',
  report: 'content-sets/default/client/reports/form.html'
}

// Every URL a page assigns to a dynamically created <script src> or <link href>.
const loadedUrls = html => [...html.matchAll(/\.(?:src|href)\s*=\s*'([^']+)'/g)].map(m => m[1])

describe('report libraries are served by the app, not a CDN', () => {
  for (const [name, file] of Object.entries(PAGES)) {
    it(`${name} loads no script or stylesheet from another host`, () => {
      const urls = loadedUrls(read(file))
      expect(urls.length).toBeGreaterThan(0)
      expect(urls.filter(u => /^(https?:)?\/\//.test(u))).toEqual([])
    })

    it(`${name} loads ECharts and Leaflet from ./libs/`, () => {
      const urls = loadedUrls(read(file))
      expect(urls).toContain('./libs/echarts.min.js')
      expect(urls).toContain('./libs/leaflet/leaflet.js')
      expect(urls).toContain('./libs/leaflet/leaflet.css')
    })
  }

  const LIB_FILES = ['echarts.min.js', 'leaflet/leaflet.js', 'leaflet/leaflet.css', 'leaflet/images/marker-icon.png']

  it('the editor build ships those files at libs/', () => {
    for (const f of LIB_FILES) expect(fs.existsSync(path.join(ROOT, 'editor/src/libs', f))).toBe(true)
    const assets = JSON.parse(read('editor/angular.json')).projects['tangerine-editor'].architect.build.options.assets
    expect(assets).toContainEqual({ glob: '**/*', input: 'src/libs', output: './libs/' })
  })

  it('the tablet build ships those files at libs/', () => {
    for (const f of LIB_FILES) expect(fs.existsSync(path.join(ROOT, 'client/src/libs', f))).toBe(true)
    const assets = JSON.parse(read('client/angular.json')).projects['tangerine-client'].architect.build.options.assets
    expect(assets).toContain('src/libs/echarts.min.js')
    expect(assets).toContainEqual({ glob: '**/*', input: 'src/libs/leaflet', output: './libs/leaflet/' })
  })
})
