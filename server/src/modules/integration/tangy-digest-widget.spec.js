/**
 * `tangy-digest-widget.js`, the form editor's authoring UI for `<tangy-digest>`.
 * No jsdom (jest cannot load its ESM dependency): the widget loads under `require` against a hand-built `window`.
 * The stub base class stands in for `TangyBaseWidget` and returns markers, not real markup.
 */
const fs = require('fs')
const path = require('path')

const WIDGET_PATH = path.join(__dirname, 'client', 'tangy-digest-widget.js')
const SOURCE = fs.readFileSync(WIDGET_PATH, 'utf8')

/** Every helper `TangyBaseWidget` offers, stubbed to a marker keyed by the method name. */
const HELPERS = {
  defaultConfig: ['Core', 'Question', 'Conditional', 'Validation', 'Advanced', 'Unimplemented'],
  upcast: ['Core', 'Question', 'Conditional', 'Validation', 'Advanced', 'Unimplemented'],
  downcast: ['Core', 'Question', 'Conditional', 'Validation', 'Advanced', 'Unimplemented'],
  renderEdit: ['Core', 'Question', 'Conditional', 'Validation', 'Advanced'],
  onSubmit: ['Core', 'Question', 'Conditional', 'Validation', 'Advanced', 'Unimplemented']
}

function makeStubBase () {
  class StubBase {}
  for (const [verb, groups] of Object.entries(HELPERS)) {
    for (const group of groups) {
      const method = `${verb}${group}Attributes`
      // `downcast*` and `renderEdit*` return markup in the real base class; the rest return config
      // objects. A stub that got that backwards would make the round-trip assertions meaningless.
      StubBase.prototype[method] = verb === 'renderEdit'
        ? () => `<!--${method}-->`
        : verb === 'downcast'
          ? () => `_${verb}${group}="1"`
          : () => ({ [`_${verb}${group}`]: true })
    }
  }
  return StubBase
}

/**
 * Load the widget against a fresh fake `window` and hand back what it registered.
 * `withBase: false` is the tablet, where no editor base class exists.
 */
function load ({ withBase = true, withRegistry = true } = {}) {
  const registered = { element: null, widget: null }
  const win = {
    customElements: {
      define: (name, cls) => { registered.element = { name, cls } },
      get: () => undefined
    }
  }
  if (withRegistry) {
    win.tangyFormEditorWidgets = {
      widgets: [],
      define: (widgetName, claimElement, widgetClass, options) => {
        registered.widget = { widgetName, claimElement, widgetClass, options }
      }
    }
  }
  if (withBase) win.TangyBaseWidget = makeStubBase()

  const previous = global.window
  global.window = win
  try {
    jest.resetModules()
    require(WIDGET_PATH)
  } finally {
    if (previous === undefined) delete global.window
    else global.window = previous
  }
  return registered
}

/** The smallest thing that answers `hasAttribute`/`getAttribute`/`querySelectorAll('option')`. */
function fakeElement (attributes, options = []) {
  return {
    hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attributes, name),
    getAttribute: (name) => attributes[name],
    // - `innerHTML` AND `textContent` ARE NOT THE SAME STRING for a label carrying an ampersand or
    // an angle bracket, and that difference is the whole of the round-trip test below. A stub
    // returning the label for both would make `&` look safe and never catch the entity creep.
    querySelectorAll: () => options.map(o => ({
      getAttribute: (name) => o[name],
      innerHTML: String(o.label)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
      textContent: o.label
    }))
  }
}

/** The shape `onSubmit` reads: a tangy-form response plus the tangy-list values. */
function fakeForm (inputs, options = []) {
  return {
    response: { items: [{ inputs: Object.entries(inputs).map(([name, value]) => ({ name, value })) }] },
    values: { options: options.map(o => Object.entries(o).map(([name, value]) => ({ name, value }))) }
  }
}

describe('tangy-digest-widget: registration', () => {
  it('registers itself with the palette, labelled, so an input type can ship from a group', () => {
    const { widget } = load()
    expect(widget.widgetName).toBe('tangy-digest-widget')
    expect(widget.claimElement).toBe('tangy-digest')
    expect(widget.options.label).toBe('Usage digest')
    expect(widget.options.icon).toBeTruthy()
  })

  it('never names itself after the element it claims', () => {
    // tangy-form-condensed-editor's wrap() would nest the element inside itself forever, and
    // `define()` throws on it. Asserted here too so the mistake is caught in this repository.
    const { widget } = load()
    expect(widget.widgetName).not.toBe(widget.claimElement)
  })

  it('defines the custom element under the same name the palette will create', () => {
    const { element, widget } = load()
    expect(element.name).toBe(widget.widgetName)
  })

  it('claims the element tangy-digest', () => {
    const { widget } = load()
    const instance = new widget.widgetClass()
    expect(instance.claimElement).toBe('tangy-digest')
  })
})

describe('tangy-digest-widget: stays silent where there is no editor', () => {
  it('registers nothing on a tablet, where TangyBaseWidget does not exist', () => {
    // The guard is the whole point: `class X extends undefined` is a TypeError, and this file is
    // imported by the SAME alternative-scripts.js the client loads.
    const registered = load({ withBase: false })
    expect(registered.widget).toBeNull()
    expect(registered.element).toBeNull()
  })

  it('registers nothing when the widget registry is absent', () => {
    const registered = load({ withRegistry: false })
    expect(registered.widget).toBeNull()
    expect(registered.element).toBeNull()
  })

  it('imports nothing, because the browser loads it as a bare module script', () => {
    // A bare specifier (`@polymer/...`) has no resolution there, and nothing builds this path:
    // release-pwa.sh only copies. Same constraint as the element itself.
    expect(SOURCE).not.toMatch(/^\s*import\s/m)
    expect(SOURCE).not.toMatch(/\bfrom\s+['"]/)
  })
})

describe('tangy-digest-widget: round trip', () => {
  const AUTHORED = {
    name: 'app_usage',
    label: 'Is the teacher using the app?',
    'question-number': '',
    period: 'week4',
    'period-label': 'Last 4 weeks',
    'location-input': 'teacher',
    'hint-text': 'These figures come from the teacher device.',
    show: 'evals.students,usage.n',
    target: 'other_input',
    threshold: '3',
    overdue: 'evals.students',
    'overdue-period': 'day14'
  }
  const OPTIONS = [
    { value: '1', label: 'Yes, used' },
    { value: '0', label: 'No, not used' }
  ]

  const instance = () => new (load().widget.widgetClass)()

  it('reads every attribute the element actually carries', () => {
    const config = instance().upcast({}, fakeElement(AUTHORED, OPTIONS))
    expect(config.period).toBe('week4')
    expect(config.periodLabel).toBe('Last 4 weeks')
    expect(config.locationInput).toBe('teacher')
    expect(config.show).toBe('evals.students,usage.n')
    expect(config.target).toBe('other_input')
    expect(config.threshold).toBe('3')
    expect(config.overdue).toBe('evals.students')
    expect(config.overduePeriod).toBe('day14')
  })

  it('reads the authored options', () => {
    const config = instance().upcast({}, fakeElement(AUTHORED, OPTIONS))
    expect(config.options).toEqual([
      { value: '1', label: 'Yes, used' },
      { value: '0', label: 'No, not used' }
    ])
  })

  it('leaves an absent attribute empty rather than undefined', () => {
    const config = instance().upcast({}, fakeElement({ name: 'x' }, []))
    expect(config.periodLabel).toBe('')
    expect(config.locationInput).toBe('')
    expect(config.show).toBe('')
    expect(config.target).toBe('')
    expect(config.options).toEqual([])
  })

  it('writes the digest attributes back in the element hyphenated spelling', () => {
    const widget = instance()
    const markup = widget.downcast(widget.upcast({}, fakeElement(AUTHORED, OPTIONS)))
    expect(markup).toMatch(/period="week4"/)
    expect(markup).toMatch(/period-label="Last 4 weeks"/)
    expect(markup).toMatch(/location-input="teacher"/)
    expect(markup).toMatch(/show="evals\.students,usage\.n"/)
    expect(markup).toMatch(/target="other_input"/)
    expect(markup).toMatch(/threshold="3"/)
    expect(markup).toMatch(/overdue="evals.students"/)
    expect(markup).toMatch(/overdue-period="day14"/)
  })

  it('writes the options back as option children, which is what the element reads', () => {
    const widget = instance()
    const markup = widget.downcast(widget.upcast({}, fakeElement(AUTHORED, OPTIONS)))
    expect(markup).toMatch(/<option value="1"\s*>Yes, used<\/option>/)
    expect(markup).toMatch(/<option value="0"\s*>No, not used<\/option>/)
  })

  /**
   * Read option text (textContent), not innerHTML: escaping innerHTML grows `&amp;` into `&amp;amp;` on every save.
   */
  it('does not grow an entity on every save', () => {
    const widget = instance()
    const AMPERSAND = [{ value: '1', label: 'Ndiyo & hapana' }]
    const once = widget.downcast(widget.upcast({}, fakeElement(AUTHORED, AMPERSAND)))
    expect(once).toMatch(/<option value="1"\s*>Ndiyo &amp; hapana<\/option>/)
    expect(once).not.toMatch(/&amp;amp;/)

    // The second trip is where it compounds: re-open what was just written, and save again.
    const twice = widget.downcast(widget.upcast({}, fakeElement(AUTHORED, AMPERSAND)))
    expect(twice).toBe(once)
  })

  it('keeps a label with markup in it as the text the coach reads, not as a tag', () => {
    const widget = instance()
    const config = widget.upcast({}, fakeElement(AUTHORED, [{ value: '1', label: 'a <b> c' }]))
    expect(config.options[0].label).toBe('a <b> c')
    expect(widget.downcast(config)).toMatch(/>a &lt;b&gt; c</)
  })

  it('opens and closes the element it claims', () => {
    const widget = instance()
    const markup = widget.downcast(widget.upcast({}, fakeElement(AUTHORED, OPTIONS)))
    expect(markup).toMatch(/<tangy-digest[\s>]/)
    expect(markup).toMatch(/<\/tangy-digest>/)
  })

  it('carries the base class attribute groups through, so nothing authored is dropped', () => {
    const widget = instance()
    const markup = widget.downcast(widget.upcast({}, fakeElement(AUTHORED, OPTIONS)))
    for (const group of ['Core', 'Question', 'Conditional', 'Validation', 'Advanced', 'Unimplemented']) {
      expect(markup).toContain(`_downcast${group}`)
    }
  })

  it('does not emit an HTML comment, which the form parser would make destructive', () => {
    // CLAUDE.md:138 — the editor's parser drops a comment and everything after it in the same
    // template. The stub helpers return markers, so strip those before looking.
    const widget = instance()
    const markup = widget
      .downcast(widget.upcast({}, fakeElement(AUTHORED, OPTIONS)))
      .replace(/\[object Object\]/g, '')
    expect(markup).not.toMatch(/<!--/)
  })
})

describe('tangy-digest-widget: saving the edit form', () => {
  const FORM = () => fakeForm({
    name: 'app_usage',
    period: 'month',
    period_label: 'Last month',
    location_input: 'teacher',
    show: 'usage.n',
    target: 'other_input',
    threshold: '3',
    overdue: 'evals.students',
    overdue_period: 'day14'
  }, [
    { value: '1', label: 'Yes' },
    { value: '0', label: 'No' }
  ])

  it('takes every digest field off the edit form', () => {
    const widget = new (load().widget.widgetClass)()
    const config = widget.onSubmit({}, FORM())
    expect(config.period).toBe('month')
    expect(config.periodLabel).toBe('Last month')
    expect(config.locationInput).toBe('teacher')
    expect(config.show).toBe('usage.n')
    expect(config.target).toBe('other_input')
    expect(config.threshold).toBe('3')
    expect(config.overdue).toBe('evals.students')
    expect(config.overduePeriod).toBe('day14')
  })

  it('takes the options off the list', () => {
    const widget = new (load().widget.widgetClass)()
    const config = widget.onSubmit({}, FORM())
    expect(config.options).toEqual([
      { value: '1', label: 'Yes' },
      { value: '0', label: 'No' }
    ])
  })

  it('survives an edit form that never rendered a digest field', () => {
    // A form saved by an older widget, or a tab the author never opened. `find()` returns
    // undefined and reading `.value` off it would throw into the editor.
    const widget = new (load().widget.widgetClass)()
    const config = widget.onSubmit({}, fakeForm({ name: 'app_usage' }, []))
    expect(config.period).toBe('week')
    expect(config.periodLabel).toBe('')
    expect(config.options).toEqual([])
  })
})

describe('tangy-digest-widget: the edit screen', () => {
  const config = () => ({
    ...new (load().widget.widgetClass)().defaultConfig,
    name: 'app_usage',
    options: [{ value: '1', label: 'Yes' }]
  })

  it('offers an input for every digest field, named as onSubmit reads it', () => {
    const markup = new (load().widget.widgetClass)().renderEdit(config())
    for (const name of ['period', 'period_label', 'location_input', 'show', 'target', 'threshold', 'overdue']) {
      expect(markup).toMatch(new RegExp(`name="${name}"`))
    }
  })

  it('offers the options list', () => {
    const markup = new (load().widget.widgetClass)().renderEdit(config())
    expect(markup).toMatch(/<tangy-list name="options">/)
    expect(markup).toMatch(/tangy-list\/new-item/)
  })

  it('shows an existing option in the list rather than an empty one', () => {
    const markup = new (load().widget.widgetClass)().renderEdit(config())
    expect(markup).toMatch(/tangy-list\/initial-items/)
    expect(markup).toMatch(/value="1"/)
  })

  it('does not offer Required, Hidden, Disabled or Identifier', () => {
    // The element implements none of them. Offering a control that does nothing is worse than
    // offering none: `renderEditCoreAttributes` takes four flags for exactly this.
    const widget = new (load().widget.widgetClass)()
    widget.renderEditCoreAttributes = (cfg, required, hidden, disabled, identifier) =>
      `<!--flags:${required},${hidden},${disabled},${identifier}-->`
    expect(widget.renderEdit(config())).toContain('<!--flags:false,false,false,false-->')
  })
})

/**
 * The widget rebuilds the element from a fixed attribute list, so an unknown attribute is silently
 * deleted on the first editor save. `periods` (the period picker menu) must survive.
 */
describe('tangy-digest-widget: the period picker survives a save', () => {
  const WITH_PICKER = {
    name: 'app_usage',
    period: 'week4',
    periods: 'week,week4,month,current',
    'location-input': 'teacher'
  }

  const widgetInstance = () => new (load().widget.widgetClass)()

  it('reads the picker menu off the authored element', () => {
    expect(widgetInstance().upcast({}, fakeElement(WITH_PICKER, [])).periods)
      .toBe('week,week4,month,current')
  })

  it('writes the picker menu back, so an editor save does not delete it', () => {
    const widget = widgetInstance()
    const markup = widget.downcast(widget.upcast({}, fakeElement(WITH_PICKER, [])))
    expect(markup).toMatch(/periods="week,week4,month,current"/)
  })

  it('leaves the menu empty on a form that never asked for one', () => {
    expect(widgetInstance().upcast({}, fakeElement({ name: 'x' }, [])).periods).toBe('')
  })
})
