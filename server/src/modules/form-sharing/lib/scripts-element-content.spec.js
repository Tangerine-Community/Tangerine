// Security regression: collectScripts:element-content-templates-evaluated-but-not-shown
const cheerio = require('cheerio')
const { collectScripts } = require('./scripts')
const load = (h) => cheerio.load(h, null, false)

describe('collectScripts element content', () => {
  it('admit: a form with no scripts reports none', () => {
    expect(collectScripts(load('<tangy-form id="f"><tangy-input name="q" label="Name"></tangy-input></tangy-form>'))).toEqual([])
  })
  it('reports code in <tangy-location> content', () => {
    const s = collectScripts(load('<tangy-form id="f"><tangy-location name="l" show-meta-data>${alert(1)}</tangy-location></tangy-form>'))
    expect(s.map(x => x.element)).toContain('tangy-location')
  })
  it('shows JS inside a <tangy-template> child attribute', () => {
    const s = collectScripts(load('<tangy-form id="f"><tangy-template id="t"><div title="${alert(1)}">x</div></tangy-template></tangy-form>'))
    expect(s.map(x => x.code).join('\n')).toContain('alert(1)')
  })
})
