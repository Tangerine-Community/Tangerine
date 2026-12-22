/**
 * The line an applied import shows while access updates in the background, tested against the real
 * `access-update-note.js` read as text (the server's jest does not transform ES modules).
 */
const fs = require('fs')
const path = require('path')

const raw = fs.readFileSync(path.join(__dirname, 'access-update-note.js'), 'utf8').replace(/\r\n/g, '\n')
const m = raw.match(/\nexport function accessUpdateText \((\w+)\) \{\n([\s\S]*?)\n\}\n/)
if (!m) throw new Error('access-update-note.js no longer exports accessUpdateText(update) as this harness expects')
// eslint-disable-next-line no-new-func
const accessUpdateText = new Function(m[1], m[2])

describe('accessUpdateText', () => {
  it('says the import is done and access is updating while it runs', () => {
    expect(accessUpdateText({ status: 'running' })).toBe('Import done — updating access in the background. Tablets get these changes on their next sync after this finishes.')
  })

  it('says access is updated when it ends', () => {
    expect(accessUpdateText({ status: 'done' })).toBe('Access updated. Tablets get these changes on their next sync.')
  })

  it('says the update failed, with the reason, and what to do', () => {
    const text = accessUpdateText({ status: 'failed', result: { accessReconcile: { failed: true, message: 'couch down' } } })
    expect(text).toBe('Import done, but updating access failed (couch down). Use “Delivery to teachers” on the Students tab to recompute it.')
  })

  it('takes the reason from a thrown update too', () => {
    expect(accessUpdateText({ status: 'failed', message: 'boom' })).toContain('(boom)')
  })

  it('declares no property that shadows a LitElement lifecycle method', () => {
    const declared = raw.match(/static get properties \(\) \{\n\s*return \{([^}]*)\}/)[1]
    const names = declared.split(',').map(entry => entry.split(':')[0].trim()).filter(Boolean)
    const lifecycle = ['update', 'render', 'updated', 'firstUpdated', 'requestUpdate', 'performUpdate', 'shouldUpdate']
    expect(names.filter(name => lifecycle.includes(name))).toEqual([])
  })

  it('follows one update once, however often the tab hands the same update back', async () => {
    const body = raw
      .replace(/^import .*$/gm, '')
      .replace('export function', 'function')
      .replace(/window\.customElements\.define\([^)]*\)/, 'return AccessUpdateNote')
    class FakeLitElement {
      constructor () {
        let value
        Object.defineProperty(this, 'accessUpdate', {
          get: () => value,
          set: next => { const old = value; value = next; if (next !== old) this.updated(new Map([['accessUpdate', old]])) }
        })
      }
      requestUpdate () {}
      dispatchEvent () {}
    }
    const html = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? values[i] : ''), '')
    const waitForAccessUpdate = jest.fn(async () => ({ status: 'done' }))
    // eslint-disable-next-line no-new-func
    const Note = new Function('LitElement', 'html', 'sharedStyles', 'waitForAccessUpdate', 'window', body)(FakeLitElement, html, null, waitForAccessUpdate, {})
    const flush = () => new Promise(resolve => setTimeout(resolve, 0))

    const note = new Note()
    const running = { status: 'running' }
    note.accessUpdate = running
    await flush()
    note.accessUpdate = running
    await flush()

    expect(waitForAccessUpdate).toHaveBeenCalledTimes(1)
    expect(note.render()).toContain('Access updated.')
  })

  it('is used by all three import tabs', () => {
    for (const tab of ['students-tab.js', 'teachers-tab.js', 'classes-tab.js']) {
      const text = fs.readFileSync(path.join(__dirname, tab), 'utf8')
      expect(`${tab}: ${/<roster-access-update-note \.accessUpdate="\$\{result\.accessUpdate\}"/.test(text)}`).toBe(`${tab}: true`)
    }
  })
})
