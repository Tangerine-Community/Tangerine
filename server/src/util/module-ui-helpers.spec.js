/**
 * `util/module-ui-helpers.js` -- the helpers every module editor screen shares (owner, 2026-11-13:
 * "extract to utils ... reuse everyone"). The same file runs in the browser (served at
 * /editor-modules/shared/ui-helpers.js, sets window.TangerineModuleUi) and here (module.exports).
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { escape, groupIdFromUrl } = require('./module-ui-helpers.js')

describe('escape', () => {
  it('escapes every character that can open a tag or close an attribute', () => {
    expect(escape(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
  })

  it('shows nothing for a missing value, and a number as text', () => {
    expect(escape(undefined)).toBe('')
    expect(escape(null)).toBe('')
    expect(escape(0)).toBe('0')
  })
})

describe('groupIdFromUrl', () => {
  it('reads the group from the editor shell route (in the hash)', () => {
    expect(groupIdFromUrl('https://x.test/app/#/groups/group-abc-1/modules/form-sharing')).toBe('group-abc-1')
  })

  it('reads the group from the server UI route', () => {
    expect(groupIdFromUrl('https://x.test/editor-modules/group-abc-1/integration/index.html')).toBe('group-abc-1')
  })

  it('returns undefined when the URL names no group', () => {
    expect(groupIdFromUrl('https://x.test/app/#/groups')).toBeUndefined()
    expect(groupIdFromUrl(undefined)).toBeUndefined()
  })
})

describe('in the browser', () => {
  it('sets one frozen global, TangerineModuleUi, when there is no module system', () => {
    const sandbox = {}
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'module-ui-helpers.js'), 'utf8'), sandbox)
    expect(typeof sandbox.TangerineModuleUi.escape).toBe('function')
    expect(typeof sandbox.TangerineModuleUi.groupIdFromUrl).toBe('function')
    expect(Object.isFrozen(sandbox.TangerineModuleUi)).toBe(true)
  })
})
