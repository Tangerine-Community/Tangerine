const fs = require('fs')
const path = require('path')
const { isRegisteredElement } = require('./elements')

describe('isRegisteredElement', () => {
  it('knows every tangy-form input the client imports', () => {
    const polyfills = fs.readFileSync(path.join(__dirname, '../../../../../client/src/polyfills.ts'), 'utf8')
    const imported = [...polyfills.matchAll(/^import ['"]tangy-form\/input\/(tangy-[a-z-]+)\.js['"]/gm)].map(m => m[1])
    expect(imported.length).toBeGreaterThan(20)
    expect(imported.filter(name => !isRegisteredElement(name))).toEqual([])
  })

  it('knows the Polymer elements tangy-form brings and refuses names it does not know', () => {
    expect(isRegisteredElement('paper-button')).toBe(true)
    expect(isRegisteredElement('tangy-made-up')).toBe(false)
    expect(isRegisteredElement('my-widget')).toBe(false)
  })
})
