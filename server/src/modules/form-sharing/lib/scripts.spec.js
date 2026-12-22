const { classifyScript, collectScripts } = require('./scripts')

describe('classifyScript', () => {
  it.each([
    "inputEnable('q2')",
    "if (getValue('q1') === '1') { itemDisable('section2') } else { itemEnable('section2') }",
    "isChecked('consent') && !notChecked('agree')",
    "getValue('age') >= 5 && getValue('age') < 18",
    "skip('q3'); unskip(\"q4\");",
    "numberOfCorrectItems('grid') > 10 ? goTo('end') : goToEnd()",
    'input.value.length > 0',
    "input.value !== ''",
    "inputs.q1.value === '1' && inputs.age.value.length >= 2"
  ])('treats %s as simple', (code) => {
    expect(classifyScript(code)).toEqual({ level: 'simple', reasons: [] })
  })

  it.each([
    ['function () { return 1 }', 'function'],
    ["(() => inputEnable('x'))()", '=>'],
    ['window.location = "https://x"', 'window'],
    ["fetch('https://x')", 'fetch'],
    ['input > 0', 'input'],
    ['input.length > 0', 'input'],
    ["input.value.toUpperCase() === 'X'", '.'],
    ['input.value()', 'input.value used as a call'],
    ['input.valueOf() > 0', 'input'],
    ["inputs.q1.value = 'x'", '='],
    ["inputs['q1'].value", 'inputs'],
    ['inputs.q1.value.length.toString()', '.'],
    ["getValue('a').toUpperCase() === 'X'", '.'],
    ["x = getValue('a')", 'x'],
    ["inputEnable('a') // later", 'comment'],
    ['inputEnable(`a${1}`)', 'template literal'],
    ["getValue['constructor']", '['],
    ["inputEnable('a'); T.form.save()", 'T']
  ])('flags %s for review', (code, reason) => {
    const out = classifyScript(code)
    expect(out.level).toBe('review')
    expect(out.reasons.join(' ')).toContain(reason)
  })

  it('flags a helper name used without a call', () => {
    expect(classifyScript('getValue').level).toBe('review')
  })

  it('flags an unterminated string', () => {
    expect(classifyScript("inputEnable('a)").level).toBe('review')
  })
})

describe('collectScripts', () => {
  const cheerio = require('cheerio')
  const html = `<tangy-form id="f" on-submit="goToEnd()">
    <tangy-form-item id="s1" on-change="if (getValue('q1') === '1') { inputEnable('q2') }" on-open="window.alert(1)">
      <tangy-input name="q1" valid-if="input.value.length > 0" show-if="isChecked('c')"></tangy-input>
      <tangy-template>\${getValue('q1')} items</tangy-template>
    </tangy-form-item>
  </tangy-form>`

  it('finds every insertion point, labels it, and classifies it', () => {
    const scripts = collectScripts(cheerio.load(html, null, false))
    expect(scripts).toEqual([
      { element: 'tangy-form', id: 'f', attribute: 'on-submit', code: 'goToEnd()', level: 'simple', reasons: [] },
      { element: 'tangy-form-item', id: 's1', attribute: 'on-change', code: "if (getValue('q1') === '1') { inputEnable('q2') }", level: 'simple', reasons: [] },
      { element: 'tangy-form-item', id: 's1', attribute: 'on-open', code: 'window.alert(1)', level: 'review', reasons: expect.any(Array) },
      { element: 'tangy-input', id: 'q1', attribute: 'valid-if', code: 'input.value.length > 0', level: 'simple', reasons: [] },
      { element: 'tangy-input', id: 'q1', attribute: 'show-if', code: "isChecked('c')", level: 'simple', reasons: [] },
      { element: 'tangy-template', id: null, attribute: '(content)', code: "${getValue('q1')} items", level: 'review', reasons: ['tangy-template content is evaluated as a JavaScript template'] }
    ])
  })
})
