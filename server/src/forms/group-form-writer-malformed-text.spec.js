const { inspect } = require('./group-form-writer.js')

const form = (label) => `<tangy-form id="f"><tangy-form-item id="i"><template><tangy-input name="a" label="${label}"></tangy-input></template></tangy-form-item></tangy-form>`

it('reads a form whose text holds two unpaired surrogates', () => {
  const $ = inspect(form('\uDC00\uDC00'))
  expect($('tangy-input').attr('name')).toBe('a')
})

it('keeps a valid surrogate pair unchanged', () => {
  expect(inspect(form('\u{1F34A}'))('tangy-input').attr('label')).toBe('\u{1F34A}')
})
