// Security regression: inspect:handler-markup-inside-attribute-values-reparsed-by-innerHTML
const { inspect } = require('./plan-copy')
const form = (label) => `<tangy-form id="f"><tangy-form-item id="i"><tangy-input name="q" label="${label}"></tangy-input></tangy-form-item></tangy-form>`

describe('inspect attribute-value markup', () => {
  it('admit: a plain label passes', () => {
    expect(() => inspect(form('Your name'))).not.toThrow()
  })
  it('control: a native on* handler is refused', () => {
    expect(() => inspect('<tangy-form id="f"><tangy-input onclick="x()"></tangy-input></tangy-form>')).toThrow(/native event handler/)
  })
  it('an entity-encoded <img onerror> in label is refused', () => {
    expect(() => inspect(form('&lt;img src=x onerror=alert(1)&gt;'))).toThrow(/refused/)
  })
})
