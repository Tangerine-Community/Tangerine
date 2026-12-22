/**
 * The Teachers tab's option setters, tested against the real `teachers-tab.js` read as text
 * (server jest does not transform ES modules). Changing accounts, trust state, Sync choice or
 * add-locations after a preview must discard that preview and return to mapping.
 */
const fs = require('fs')
const path = require('path')

const raw = fs.readFileSync(path.join(__dirname, 'teachers-tab.js'), 'utf8').replace(/\r\n/g, '\n')

// Lift one class method out of the source as a plain function taking `this`.
function method (name) {
  const m = raw.match(new RegExp(`\\n  ${name} \\((\\w+)\\) \\{\\n([\\s\\S]*?)\\n  \\}\\n`))
  if (!m) throw new Error(`teachers-tab.js no longer has ${name}(arg) as this harness expects`)
  // eslint-disable-next-line no-new-func
  return new Function(m[1], m[2])
}

// A screen showing a preview, ready to apply.
const previewed = () => ({ step: 'report', report: { rows: 3 }, result: { ok: true }, acknowledged: true })

const SETTERS = [
  { name: 'setCreateAccounts', field: 'createAccounts', value: true },
  { name: 'setTrustState', field: 'trustState', value: 'unconfirmed' },
  { name: 'setSyncMode', field: 'syncMode', value: 'location' },
  { name: 'setAddLocations', field: 'addLocations', value: true }
]

describe('teachers-tab option setters', () => {
  for (const { name, field, value } of SETTERS) {
    describe(name, () => {
      const fn = method(name)

      it('sets the option (admit case)', () => {
        const tab = previewed()
        fn.call(tab, value)
        expect(tab[field]).toBe(value)
      })

      it('drops the preview on screen and goes back to mapping', () => {
        const tab = previewed()
        fn.call(tab, value)
        expect(tab.report).toBeNull()
        expect(tab.result).toBeNull()
        expect(tab.step).toBe('map')
      })

      it('leaves a screen that is not on the preview step where it is', () => {
        const tab = Object.assign(previewed(), { step: 'upload' })
        fn.call(tab, value)
        expect(tab.step).toBe('upload')
      })
    })
  }

  it('setCreateAccounts also clears the acknowledgement given for the old preview', () => {
    const tab = previewed()
    method('setCreateAccounts').call(tab, true)
    expect(tab.acknowledged).toBe(false)
  })
})
