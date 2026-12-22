/**
 * The automatic upgrade copies the ECharts report: the editor dashboard is replaced only when it is an old default (Plotly, roster-only, old response URL),
 * the on-device report form only where it still uses Plotly (a group's own non-Plotly report is never clobbered).
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { copyEchartsReport } = require('./v3.50.3.js')

const DEFAULT = path.join(__dirname, '..', '..', '..', 'content-sets', 'default')
const PAGES = ['editor/index.html', 'client/reports/form.html', 'client/report-core.js']
const PLOTLY_FORM = "<script>Plotly.setPlotConfig({ locale: 'en' }); Plotly.newPlot(div, data)</script>"
const PLOTLY_EDITOR = "<script>s.setAttribute('src','https://cdn.plot.ly/plotly-latest.min.js')</script>"
const CUSTOM = '<tangy-form id="reports"><p>our own echarts dashboard</p></tangy-form>'

describe('copyEchartsReport', () => {
  let dir
  const write = (p, text) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text) }
  const read = p => fs.readFileSync(path.join(dir, p), 'utf8')
  const shipped = p => fs.readFileSync(path.join(DEFAULT, p), 'utf8')
  const run = groupIds => copyEchartsReport({ groupsDir: dir, sourceDir: DEFAULT, groupIds })
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echarts-report-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('gives a pre-v3.50.1 group the shipped ECharts report and report-core.js', async () => {
    write('group-old/editor/index.html', PLOTLY_EDITOR)
    write('group-old/client/reports/form.html', PLOTLY_FORM)

    const result = await run(['group-old'])

    for (const page of PAGES) {
      expect(read(`group-old/${page}`)).toBe(shipped(page))
    }
    expect(read('group-old/client/reports/form.html')).not.toMatch(/plotly/i)
    expect(read('group-old/editor/index.html')).toMatch(/echarts/i)
    expect(result).toEqual({ copied: 3, failed: 0 })
  })

  it('replaces an old roster-only editor page', async () => {
    write('group-roster/editor/index.html', '<roster-import-app></roster-import-app>')

    await run(['group-roster'])

    expect(read('group-roster/editor/index.html')).toBe(shipped('editor/index.html'))
  })

  it('leaves a custom editor dashboard alone', async () => {
    write('group-own/editor/index.html', CUSTOM)

    expect(await run(['group-own'])).toEqual({ copied: 0, failed: 0 })
    expect(read('group-own/editor/index.html')).toBe(CUSTOM)
  })

  it('leaves a report form with no Plotly alone, and still adds a missing report-core.js', async () => {
    write('group-custom/editor/index.html', CUSTOM)
    write('group-custom/client/reports/form.html', CUSTOM)

    const result = await run(['group-custom'])

    expect(read('group-custom/client/reports/form.html')).toBe(CUSTOM)
    expect(read('group-custom/client/report-core.js')).toBe(shipped('client/report-core.js'))
    expect(result).toEqual({ copied: 1, failed: 0 })
  })

  it('does not overwrite a report-core.js the group already has', async () => {
    write('group-edited/client/reports/form.html', PLOTLY_FORM)
    write('group-edited/client/report-core.js', '// edited core')

    await run(['group-edited'])

    expect(read('group-edited/client/report-core.js')).toBe('// edited core')
    expect(read('group-edited/client/reports/form.html')).toBe(shipped('client/reports/form.html'))
  })

  // Run-5 #6: the rig groups ran v3.50.3 on 11-11 with the ECharts page that read /app/:g/responsesByMonthAndFormId.
  // Re-running step 0 must hand them the shipped page that reads the gated /group-dashboard route.
  it('replaces an ECharts dashboard still calling the old response URL with one calling /group-dashboard/', async () => {
    const shippedPage = shipped('editor/index.html')
    const NEW_CALL = "reportXhrGet('/group-dashboard/byMonthAndFormId/' + group + '/' + viewKey)"
    const OLD_CALL = "reportXhrGet('/app/' + group + '/responsesByMonthAndFormId/' + viewKey)"
    expect(shippedPage).toContain(NEW_CALL)
    expect(shippedPage).not.toContain('responsesByMonthAndFormId')
    write('group-echarts/editor/index.html', shippedPage.replace(NEW_CALL, OLD_CALL))

    await run(['group-echarts'])

    expect(read('group-echarts/editor/index.html')).toBe(shippedPage)
  })

  it('writes nothing on a second run', async () => {
    write('group-old/editor/index.html', PLOTLY_EDITOR)
    write('group-old/client/reports/form.html', PLOTLY_FORM)
    await run(['group-old'])

    expect(await run(['group-old'])).toEqual({ copied: 0, failed: 0 })
  })

  it('skips a group with no report layout instead of creating one', async () => {
    write('group-demo/client/forms.json', '[]')

    expect(await run(['group-demo'])).toEqual({ copied: 0, failed: 0 })
    expect(fs.existsSync(path.join(dir, 'group-demo/client/reports'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'group-demo/editor'))).toBe(false)
  })
})

describe('v3.50.3 upgrade', () => {
  it('runs the report copy before the ./libs rewrite, so the runner applies it at server start', () => {
    const source = fs.readFileSync(path.join(__dirname, 'v3.50.3.js'), 'utf8')
    const body = source.slice(source.indexOf('async function go ()'))
    const copy = body.indexOf('copyEchartsReport(')
    expect(copy).toBeGreaterThan(-1)
    expect(copy).toBeLessThan(body.indexOf('rewriteGroupReportLibs('))
  })
})
