/**
 * `<tangy-digest-widget>` — the form editor's authoring UI for `<tangy-digest>`.
 *
 * Without it the editor has no widget claiming `tangy-digest`, so `tangy-form-condensed-editor`'s
 * `wrap()` falls through to its last branch and wraps the element in a `tangy-box` — an author sees
 * a raw HTML box instead of a question, and the "Insert Here" palette offers no way to add one.
 *
 * ⛔ PLAIN ESM, NO IMPORTS, for the same reason as `tangy-digest.js` beside it. This file ships in
 * the group's `client/modules/` and is loaded by the generated `alternative-scripts.js`, which both
 * `client/index.html` and `editor/src/index.html` pull in as a bare `<script type="module">`.
 * Nothing builds that path, so a bare specifier (`../tangy-base-widget.js`, `@polymer/...`) would
 * never resolve.
 *
 * That is why the base class arrives on `window`: `tangy-base-widget.js` exports it AND assigns
 * `window.TangyBaseWidget`, which is the seam that lets a widget live outside the editor package.
 * Everything the edit screen below renders — `tangy-form`, `tangy-input`, `tangy-list` — is already
 * registered by the editor's own bundle by the time this runs.
 *
 * ⛔ THE SAME FILE REACHES A TABLET. `alternative-scripts.js` is one manifest for both hosts, so the
 * client imports this too. There is no base class there and no registry, hence the guard: the file
 * must be inert on a tablet, not throw.
 *
 * The widget holds no vocabulary either. `show` is a free-text list of figures the digest carries,
 * because which figures exist is decided by the pipeline, not here — see the element's header.
 */
(function () {
  const WIDGET = 'tangy-digest-widget'
  const CLAIMS = 'tangy-digest'

  // The editor, and only the editor. On a tablet `class X extends undefined` is a TypeError that
  // would take down every later script in the manifest with it.
  if (!window.TangyBaseWidget || !window.tangyFormEditorWidgets) return
  if (window.customElements && window.customElements.get(WIDGET)) return

  /** Attribute- and text-safe. An author types these, and a stray quote would break the markup. */
  const esc = (value) => String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')

  /** One attribute off the authored element, or '' — never undefined, which would print as "undefined". */
  const attr = (element, name) =>
    element.hasAttribute(name) ? element.getAttribute(name) : ''

  /**
   * One field off the edit form.
   *
   * `find()` returns undefined for a field an older widget never rendered, and reading `.value` off
   * that throws into the editor's save path, which is the one place an author cannot recover from.
   */
  const field = (formEl, name, fallback = '') => {
    const items = (formEl && formEl.response && formEl.response.items) || []
    const inputs = (items[0] && items[0].inputs) || []
    const found = inputs.find((input) => input && input.name === name)
    const value = found ? found.value : undefined
    return value === undefined || value === null || value === '' ? fallback : value
  }

  class TangyDigestWidget extends window.TangyBaseWidget {
    get claimElement () {
      return CLAIMS
    }

    get defaultConfig () {
      return {
        ...this.defaultConfigCoreAttributes(),
        ...this.defaultConfigQuestionAttributes(),
        ...this.defaultConfigConditionalAttributes(),
        ...this.defaultConfigValidationAttributes(),
        ...this.defaultConfigAdvancedAttributes(),
        ...this.defaultConfigUnimplementedAttributes(),
        period: 'week',
        periods: '',
        periodLabel: '',
        locationInput: '',
        show: '',
        target: '',
        threshold: '',
        overdue: '',
        overduePeriod: '',
        options: []
      }
    }

    upcast (config, element) {
      return {
        ...this.upcastCoreAttributes(config, element),
        ...this.upcastQuestionAttributes(config, element),
        ...this.upcastConditionalAttributes(config, element),
        ...this.upcastValidationAttributes(config, element),
        ...this.upcastAdvancedAttributes(config, element),
        ...this.upcastUnimplementedAttributes(config, element),
        period: attr(element, 'period') || 'week',
        periods: attr(element, 'periods'),
        periodLabel: attr(element, 'period-label'),
        locationInput: attr(element, 'location-input'),
        show: attr(element, 'show'),
        target: attr(element, 'target'),
        threshold: attr(element, 'threshold'),
        overdue: attr(element, 'overdue'),
        overduePeriod: attr(element, 'overdue-period'),
        // The authoring format for a Tangerine choice input, the same as tangy-radio-buttons. The
        // element reads these children in connectedCallback before it renders.
        //
        // ⛔ `textContent`, NOT `innerHTML`, and this widget differs from the core ones on purpose.
        // They read markup and write it back raw, so a label round-trips unchanged. This one
        // escapes on the way out (see `downcast`), and reading markup into an escaping writer makes
        // the label GROW an entity on every save: an authored `&` is read back as `&amp;`, written
        // as `&amp;amp;`, read again as that. Text in, text out, and it is the same string
        // `tangy-digest.js:227` reads to paint the button.
        options: [...element.querySelectorAll('option')].map((option) => ({
          value: option.getAttribute('value'),
          label: option.textContent
        }))
      }
    }

    downcast (config) {
      return `
      <tangy-digest
        ${this.downcastCoreAttributes(config)}
        ${this.downcastQuestionAttributes(config)}
        ${this.downcastConditionalAttributes(config)}
        ${this.downcastValidationAttributes(config)}
        ${this.downcastAdvancedAttributes(config)}
        ${this.downcastUnimplementedAttributes(config)}
        period="${esc(config.period || 'week')}"
        periods="${esc(config.periods)}"
        period-label="${esc(config.periodLabel)}"
        location-input="${esc(config.locationInput)}"
        show="${esc(config.show)}"
        target="${esc(config.target)}"
        threshold="${esc(config.threshold)}"
        overdue="${esc(config.overdue)}"
        overdue-period="${esc(config.overduePeriod)}"
      >
        ${(config.options || [])
          .map((option) => `<option value="${esc(option.value)}">${esc(option.label)}</option>`)
          .join('\n        ')}
      </tangy-digest>
    `
    }

    renderInfo (config) {
      const icon = (this.shadowRoot.querySelector('#icon').innerHTML =
        '<span class="header-text"><mwc-icon>insights</mwc-icon><span>')
      const name = (this.shadowRoot.querySelector('#name').innerHTML =
        `<span class="header-text">${esc(config.name)}</span>`)
      return `${icon} ${name} ${this.downcast(config)}`
    }

    renderEdit (config) {
      const action = config.name ? 'Edit' : 'Add'
      return `
      <h3>${action} usage digest</h3>
      <tangy-form id="tangy-digest-widget-form">
        <tangy-form-item>
          <template>
            <paper-tabs selected="0">
                <paper-tab>Question</paper-tab>
                <paper-tab>Conditional Display</paper-tab>
                <paper-tab>Validation</paper-tab>
                <paper-tab>Advanced</paper-tab>
            </paper-tabs>
            <iron-pages selected="">
              <div>
                ${/* The element implements none of Required, Hidden, Disabled or Identifier, and a
                     control that does nothing is worse than no control at all. */ ''}
                ${this.renderEditCoreAttributes(config, false, false, false, false)}
                ${this.renderEditQuestionAttributes(config)}

                <h2>Digest</h2>
                <tangy-input
                  name="period"
                  inner-label="Period"
                  hint-text="Which column of the digest decides the suggested answer and is shown: week, month, current (all time), or a rolling window the pipeline publishes such as week4."
                  value="${esc(config.period || 'week')}">
                </tangy-input>
                <tangy-input
                  name="periods"
                  inner-label="Periods the coach can pick"
                  hint-text="Optional. A comma-separated menu, e.g. week,week4,month,current — leave empty for no picker. Add |My words after a period to name it in this form's language; otherwise the name is translated through the group's translation file."
                  value="${esc(config.periods)}">
                </tangy-input>
                <tangy-input
                  name="period_label"
                  inner-label="Period label"
                  hint-text="What to call that period on screen. Shown verbatim, so write it in the language of this form."
                  value="${esc(config.periodLabel)}">
                </tangy-input>
                <tangy-input
                  name="location_input"
                  inner-label="Location input"
                  hint-text="The name of the tangy-location on this form whose value carries the school and teacher. Leave empty to find it by shape."
                  value="${esc(config.locationInput)}">
                </tangy-input>
                <tangy-input
                  name="show"
                  inner-label="Figures to show"
                  hint-text="Comma list, such as evals.students,usage.n. Empty shows everything the digest carries. A figure the digest does not carry is dropped, so a form outlives a pipeline that loses an input."
                  value="${esc(config.show)}">
                </tangy-input>
                <tangy-input
                  name="target"
                  inner-label="Target input"
                  hint-text="Optional. The name of another input in this same question to receive the same answer. Works with a text, select, radio, checkbox or toggle input; an input in another question is not reachable."
                  value="${esc(config.target)}">
                </tangy-input>
                <tangy-input
                  name="threshold"
                  inner-label="Threshold"
                  hint-text="Optional. How many recorded activities in the period pre-select the first option. Empty means 1."
                  value="${esc(config.threshold)}">
                </tangy-input>
                <tangy-input
                  name="overdue"
                  inner-label="Due for testing"
                  hint-text="Optional. A figure such as evals.students: shows how many were seen ever but not in this period."
                  value="${esc(config.overdue)}">
                </tangy-input>
                <tangy-input
                  name="overdue_period"
                  inner-label="Due for testing window"
                  hint-text="Optional. The period the due count uses, e.g. day14 for Teach's 14-day rule. Empty means the period above."
                  value="${esc(config.overduePeriod)}">
                </tangy-input>

                <h2>Options</h2>
                <p>The answers the coach can choose. The digest pre-selects one of them; the coach can always override, and the stored value is their answer.</p>
                <tangy-list name="options">
                  <template type="tangy-list/new-item">
                    <tangy-input name="value" allowed-pattern="[a-zA-Z0-9\-_]" hint-text="Enter the variable value of the option" inner-label="Value" type="text"></tangy-input>
                    <tangy-input name="label" hint-text="Enter the display label of the option" inner-label="Label" type="text"></tangy-input>
                  </template>
                  ${
                    (config.options || []).length > 0
                      ? `
                    <template type="tangy-list/initial-items">
                      ${config.options
                        .map(
                          (option) => `
                        <tangy-list-item>
                          <tangy-input name="value" allowed-pattern="[a-zA-Z0-9\-_]" hint-text="Enter the variable value of the option" inner-label="Value" type="text" value="${esc(option.value)}"></tangy-input>
                          <tangy-input name="label" hint-text="Enter the display label of the option" inner-label="Label" type="text" value="${esc(option.label)}"></tangy-input>
                        </tangy-list-item>
                      `
                        )
                        .join('')}
                    </template>
                  `
                      : ''
                  }
                </tangy-list>
              </div>
              <div>
                ${this.renderEditConditionalAttributes(config)}
              </div>
              <div>
                ${this.renderEditValidationAttributes(config)}
              </div>
              <div>
                ${this.renderEditAdvancedAttributes(config)}
              </div>
            </iron-pages>
          </template>
        </tangy-form-item>
      </tangy-form>
    `
    }

    onSubmit (config, formEl) {
      return {
        ...this.onSubmitCoreAttributes(config, formEl, false, false, false, false),
        ...this.onSubmitQuestionAttributes(config, formEl),
        ...this.onSubmitConditionalAttributes(config, formEl),
        ...this.onSubmitValidationAttributes(config, formEl),
        ...this.onSubmitAdvancedAttributes(config, formEl),
        ...this.onSubmitUnimplementedAttributes(config, formEl),
        period: field(formEl, 'period', 'week'),
        periods: field(formEl, 'periods'),
        periodLabel: field(formEl, 'period_label'),
        locationInput: field(formEl, 'location_input'),
        show: field(formEl, 'show'),
        target: field(formEl, 'target'),
        threshold: field(formEl, 'threshold'),
        overdue: field(formEl, 'overdue'),
        overduePeriod: field(formEl, 'overdue_period'),
        options: ((formEl && formEl.values && formEl.values.options) || []).map((item) =>
          item.reduce((acc, input) => ({ ...acc, [input.name]: input.value }), {})
        )
      }
    }
  }

  window.customElements.define(WIDGET, TangyDigestWidget)
  // ⛔ The widget name MUST differ from the element it claims: wrap() matches a node against
  // claimElement and then creates widgetName, so equal names nest the element inside itself.
  // `define()` throws on it.
  window.tangyFormEditorWidgets.define(WIDGET, CLAIMS, TangyDigestWidget, {
    label: 'Usage digest',
    icon: 'insights'
  })
})()
