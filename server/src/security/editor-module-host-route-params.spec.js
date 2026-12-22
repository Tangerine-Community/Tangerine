/**
 * module-host.component.ts load() builds `/editor-modules/${groupId}/${moduleId}/index.html` from decoded route params, so a traversal moduleId selects another route.
 * No source edits: the load() text is read with fs, transpiled with the repo's typescript and run with stubs (http, container, a minimal DOMParser); Angular is not run.
 */
const fs = require('fs')
const path = require('path')
const ts = require('typescript')

// Minimal DOMParser stand-in (jsdom's ESM deps do not load under this jest config). Bodies used
// here carry no <script>, so only title and body markup matter; `document` is never reached.
class StubDOMParser {
  parseFromString(html) {
    const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || ''
    const body = (html.match(/<body>([\s\S]*)<\/body>/) || [])[1] || ''
    return { title, querySelectorAll: () => [], body: { innerHTML: body } }
  }
}

const ROOT = path.join(__dirname, '..', '..', '..')
const SRC = path.join(ROOT, 'editor', 'src', 'app', 'groups', 'module-host', 'module-host.component.ts')
const { moduleHostTitle } = require(path.join(ROOT, 'editor', 'src', 'app', 'groups', 'module-sections.ts'))

function loadHostClass() {
  const text = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n')
  const m = text.match(/\n(  private async load\([\s\S]*?\n  \}\n)/)
  if (!m) throw new Error('load() not found in module-host.component.ts')
  const js = ts.transpileModule(`class Host {\n${m[1]}\n}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  return new Function('moduleHostTitle', 'document', 'DOMParser', `${js}\nreturn Host`)(moduleHostTitle, undefined, StubDOMParser)
}

const PAYLOAD = '<tangy-form on-open="window.__pwned=1"></tangy-form>'

function harness(body) {
  const Host = loadHostClass()
  const requested = []
  const host = Object.assign(new Host(), {
    http: { get: (url) => { requested.push(url); return { toPromise: async () => body } } },
    container: { nativeElement: { innerHTML: '' } }
  })
  return { host, requested }
}

// The only path a module UI request may resolve to: /editor-modules/<group>/<module>/index.html
const isModuleIndex = (url) => {
  const u = new URL(url, 'https://pro.test/')
  const seg = u.pathname.split('/')
  return u.search === '' && u.hash === '' && seg.length === 5 && seg[1] === 'editor-modules' && seg[4] === 'index.html'
}

describe('ModuleHostComponent.load route params', () => {
  it('admit: group-abc / roster fetches the module index and injects it', async () => {
    const { host, requested } = harness('<html><head><title>Roster</title></head><body><p>ok</p></body></html>')
    await host.load('group-abc', 'roster')
    expect(requested).toEqual(['/editor-modules/group-abc/roster/index.html'])
    expect(host.container.nativeElement.innerHTML).toBe('<p>ok</p>')
    expect(host.title).toBe('Roster')
  })

  const bad = [
    ['moduleId with ../ and # (decoded %2F/%23)', 'group-x', '../../app/group-x/response-variable-value/r1/v1#'],
    ['moduleId with ?', 'group-x', 'roster?x='],
    ['groupId with ..', '..', 'roster'],
    ['groupId with /', 'group-x/../../app', 'roster']
  ]
  for (const [name, groupId, moduleId] of bad) {
    it(`refuses ${name} before building the fetch URL`, async () => {
      const { host, requested } = harness(`<html><body>${PAYLOAD}</body></html>`)
      try { await host.load(groupId, moduleId) } catch (e) { /* refusal by throwing is acceptable */ }
      expect(requested.filter(u => !isModuleIndex(u))).toEqual([])
      expect(host.container.nativeElement.innerHTML).not.toContain('tangy-form')
    })
  }
})
