/**
 * v3.50.3 step 3: group copies of the Data Dashboard and report form load ECharts and Leaflet from a CDN, which the editor CSP blocks.
 * The step points them at the copies shipped under ./libs/ and touches nothing else in the file.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { selfHostReportLibs, sendTileReferrer, rewriteGroupReportLibs } = require('./v3.50.3.js')

// The tile layer as content sets shipped it before 5eeb40779, and as the upgrade must leave it.
const tileLayer = (eol, policy) => [
  "    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {",
  "      maxZoom: 19, attribution: '© OpenStreetMap contributors'" + (policy ? ", referrerPolicy: 'strict-origin-when-cross-origin'" : ''),
  '    }).addTo(map);'
].join(eol)

const OLD = [
  "s1.src = 'https://cdn.jsdelivr.net/npm/echarts@5.5.1/dist/echarts.min.js';",
  "lcss.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';",
  "l1.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';"
].join('\n')
const NEW = [
  "s1.src = './libs/echarts.min.js';",
  "lcss.href = './libs/leaflet/leaflet.css';",
  "l1.src = './libs/leaflet/leaflet.js';"
].join('\n')

describe('selfHostReportLibs', () => {
  it('points the three CDN libraries at ./libs/', () => {
    expect(selfHostReportLibs(OLD)).toBe(NEW)
  })

  it('returns null when the file loads nothing from the CDN, so it is not rewritten', () => {
    expect(selfHostReportLibs(NEW)).toBeNull()
    expect(selfHostReportLibs('<tangy-form id="custom"></tangy-form>')).toBeNull()
  })
})

describe('sendTileReferrer', () => {
  it('adds the origin referrer policy to the OSM tile layer, whatever the line endings', () => {
    expect(sendTileReferrer(tileLayer('\n'))).toBe(tileLayer('\n', true))
    expect(sendTileReferrer(tileLayer('\r\n'))).toBe(tileLayer('\r\n', true))
  })

  it('returns null when the tile layer already has it, or there is none', () => {
    expect(sendTileReferrer(tileLayer('\n', true))).toBeNull()
    expect(sendTileReferrer('function renderMap () {}')).toBeNull()
  })
})

describe('rewriteGroupReportLibs', () => {
  let dir
  const write = (p, text) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text) }
  const read = p => fs.readFileSync(path.join(dir, p), 'utf8')
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-libs-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('rewrites both report pages in every group, leaves custom pages alone, and is safe to re-run', async () => {
    write('group-a/editor/index.html', `<p>dash</p>\n${OLD}`)
    write('group-a/client/reports/form.html', `<p>report</p>\n${OLD}`)
    write('group-b/editor/index.html', '<p>custom dashboard, no CDN</p>')
    // group-c has no report pages at all

    const first = await rewriteGroupReportLibs({ groupsDir: dir, groupIds: ['group-a', 'group-b', 'group-c'] })
    expect(first).toEqual({ rewritten: 2, failed: 0 })
    expect(read('group-a/editor/index.html')).toBe(`<p>dash</p>\n${NEW}`)
    expect(read('group-a/client/reports/form.html')).toBe(`<p>report</p>\n${NEW}`)
    expect(read('group-b/editor/index.html')).toBe('<p>custom dashboard, no CDN</p>')

    expect(await rewriteGroupReportLibs({ groupsDir: dir, groupIds: ['group-a', 'group-b', 'group-c'] })).toEqual({ rewritten: 0, failed: 0 })
  })

  it("gives each group's own report-core.js the tile referrer policy", async () => {
    write('group-a/client/report-core.js', tileLayer('\r\n'))
    expect(await rewriteGroupReportLibs({ groupsDir: dir, groupIds: ['group-a'] })).toEqual({ rewritten: 1, failed: 0 })
    expect(read('group-a/client/report-core.js')).toBe(tileLayer('\r\n', true))
    expect(await rewriteGroupReportLibs({ groupsDir: dir, groupIds: ['group-a'] })).toEqual({ rewritten: 0, failed: 0 })
  })
})
