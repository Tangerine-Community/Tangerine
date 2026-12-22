/**
 * The editor's `index.html` must not load unpinned third-party scripts (e.g. the plotly-latest CDN tag): no version, no integrity hash,
 * full access to the operator's session. Content sets that use Plotly inject their own copy.
 */
const fs = require('fs')
const path = require('path')

const REPO = path.resolve(__dirname, '../../..')

function readIfPresent (relative) {
  const target = path.join(REPO, relative)
  return fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
}

describe('third-party scripts in the editor shell', () => {
  it('does not load Plotly from a CDN', () => {
    const html = readIfPresent('editor/src/index.html')
    if (html === null) { return }
    expect(html).not.toMatch(/plot\.ly/i)
  })

  it('loads no unpinned script from any host other than the font provider', () => {
    const html = readIfPresent('editor/src/index.html')
    if (html === null) { return }
    const external = (html.match(/<script[^>]+src=["']https?:\/\/[^"']+["']/gi) || [])
      .filter(tag => !/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(tag))
    expect(external).toEqual([])
  })

  it('does not carry a plotly dependency the client never imports', () => {
    const pkg = readIfPresent('client/package.json')
    if (pkg === null) { return }
    expect(Object.keys(JSON.parse(pkg).dependencies || {}).filter(d => /plotly/i.test(d))).toEqual([])
  })
})
