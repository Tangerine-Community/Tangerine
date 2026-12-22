import { LitElement, html, css } from 'lit-element'
import { sharedStyles } from './shared-styles.js'
import { getTemplates, putTemplate, currentGroupId } from '../lib/api.js'
import { loadRuntime, generateTemplate, inputsByName } from '../services/template-source.js'

/**
 * The Templates tab: generate a blank record shape from the group's released app, then store it.
 * Browser-only (the server has no DOM or widget bundle); the shape and `on-open` errors are shown before storing.
 */
const FORMS = [
  { id: 'student-registration', label: 'Student identity', need: 'required',
    why: 'The shape of every imported student core. The import refuses to run without it.' },
  { id: 'student-annex', label: 'Student contact annex', need: 'optional',
    why: 'Only needed if your file carries contact fields. Without it identities still import.' },
  { id: 'class-registration', label: 'Class', need: 'later', why: 'Used by the Classes import, Phase 3.' },
  // A teacher's identity record IS a `user-profile` response. `teacher-registration` is not a form every
  // content set has -- SEF has none -- so offering it only produced a 404 (docs/roster/07-TEMPLATES.md).
  { id: 'user-profile', label: 'Teacher (user profile)', need: 'later',
    why: 'Used by the Teachers import. A teacher’s identity record is a user profile.' }
]

class TemplatesTab extends LitElement {
  static get properties () {
    return {
      stored: { type: Object },
      loading: { type: Boolean },
      busyFormId: { type: String },
      progress: { type: String },
      result: { type: Object },
      error: { type: String }
    }
  }

  static get styles () {
    return [sharedStyles, css`
      .form-row { display: grid; grid-template-columns: 1fr auto; gap: 10px 16px; align-items: center;
        padding: 12px 0; border-top: 1px solid var(--tc-gray-light); }
      .form-row:first-of-type { border-top: 0; }
      .names { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
      .name { font-size: 12px; font-family: ui-monospace, monospace; padding: 3px 8px;
        border: 1px solid var(--tc-gray-light); border-radius: 10px; }
    `]
  }

  constructor () {
    super()
    this.stored = null
    this.loading = true
    this.busyFormId = ''
    this.progress = ''
    this.result = null
    this.error = ''
    // One runtime for the whole session: loading the released bundle takes seconds, and the custom
    // element registrations it performs are permanent inside that iframe anyway.
    this._runtime = null
  }

  async connectedCallback () {
    super.connectedCallback()
    await this.refresh()
  }

  disconnectedCallback () {
    super.disconnectedCallback()
    if (this._runtime) { this._runtime.destroy(); this._runtime = null }
  }

  async refresh () {
    this.loading = true
    try {
      const response = await getTemplates()
      this.stored = (response && response.templates) || {}
    } catch (error) {
      this.error = error.message
    } finally {
      this.loading = false
    }
  }

  async runtime () {
    if (!this._runtime) {
      this.progress = 'Loading the released app’s form widgets…'
      this._runtime = await loadRuntime(currentGroupId())
    }
    return this._runtime
  }

  /**
   * Generate, but do NOT store. Two steps on purpose: the generated shape is the thing worth looking at,
   * and a template with zero inputs -- which is exactly what an un-navigated form produces -- would
   * otherwise become the skeleton of every record in the group.
   */
  async onGenerate (formId) {
    this.busyFormId = formId
    this.error = ''
    this.result = null
    try {
      const group = currentGroupId()
      const runtime = await this.runtime()

      this.progress = `Fetching ${formId}/form.html…`
      const markupResponse = await fetch(`/app/${group}/assets/${formId}/form.html`)
      if (!markupResponse.ok) {
        throw new Error(`This group has no "${formId}" form (form.html returned ${markupResponse.status}). ` +
          'That form is not part of its content set.')
      }
      const formHtml = await markupResponse.text()

      this.progress = `Opening ${formId} in the released widgets…`
      const generated = await generateTemplate(runtime, group, formId)

      const names = [...inputsByName(generated.response).keys()]
      this.result = {
        formId,
        template: generated.response,
        formHtml,
        releaseUuid: runtime.release.uuid,
        channel: runtime.release.channel,
        names,
        options: generated.options || {},
        onOpenErrors: generated.errors || [],
        stored: false
      }
      this.progress = ''
      // The result card renders below the form list, so on a short window "Generate" looks like it saved
      // and the second step is never seen. Bring it into view rather than relying on the operator
      // scrolling to find out that nothing happened.
      await this.updateComplete
      const card = this.shadowRoot.querySelector('#generated')
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch (error) {
      this.error = error.message
      this.progress = ''
    } finally {
      this.busyFormId = ''
    }
  }

  async onStore () {
    const result = this.result
    if (!result) return
    this.busyFormId = result.formId
    this.error = ''
    try {
      const response = await putTemplate(result.formId, {
        template: result.template, formHtml: result.formHtml, releaseUuid: result.releaseUuid,
        options: result.options
      })
      if (response && response.ok === false) {
        // The server validates rather than cleans this payload -- a refusal is the finding, so it is
        // shown with its code and not softened.
        throw new Error(`${response.code}: ${response.message}`)
      }
      this.result = Object.assign({}, result, { stored: true, outcome: response.outcome })
      await this.refresh()
      // The Students tab is blocked until a template exists and needs this form's field names to build its
      // mapping. Telling the shell here means storing one unblocks it immediately, rather than after a
      // reload nobody knows to perform.
      this.dispatchEvent(new CustomEvent('roster-templates-changed', { bubbles: true, composed: true }))
    } catch (error) {
      this.error = error.message
    } finally {
      this.busyFormId = ''
    }
  }

  render () {
    return html`
      <div class="card">
        <div class="card__title">
          <h2>Record templates</h2>
          <span class="muted">${currentGroupId()}</span>
        </div>
        <p>
          An imported student is a real form record, not a table row. The shape has to come from this
          group’s <strong>released</strong> app — the same build the tablets run — so it is generated
          here, in your browser, and stored once. Redo it whenever the form or the release changes.
        </p>

        ${this.error ? html`<div class="note note--warn"><strong>${this.error}</strong></div>` : ''}
        ${this.progress ? html`<p class="muted">${this.progress}</p>` : ''}

        ${this.loading ? html`<p class="muted">Reading stored templates…</p>` : FORMS.map(form => this.renderForm(form))}
      </div>

      ${this.result ? this.renderResult() : ''}
    `
  }

  renderForm (form) {
    const stored = (this.stored || {})[form.id]
    return html`
      <div class="form-row">
        <div>
          <strong>${form.label}</strong>
          <span class="badge badge--${form.need === 'required' ? 'error' : 'warning'}">${form.need}</span>
          <span class="mono muted"> ${form.id}</span>
          <div class="hint">${form.why}</div>
          <div class="hint">
            ${stored
              ? html`Stored from release <span class="mono">${stored.releaseUuid || '—'}</span>,
                     fingerprint <span class="mono">${String(stored.fingerprint || '').slice(0, 10)}</span>.`
              : html`<strong>Not stored.</strong>`}
          </div>
        </div>
        <button class="${stored ? 'secondary' : 'primary'}"
          ?disabled="${!!this.busyFormId}"
          title="Builds the shape and shows it to you. Storing is a second, explicit step."
          @click="${() => this.onGenerate(form.id)}">
          ${this.busyFormId === form.id ? 'Working…' : stored ? 'Regenerate…' : 'Generate…'}
        </button>
      </div>
    `
  }

  renderResult () {
    const result = this.result
    const empty = result.names.length === 0
    return html`
      <div class="card" id="generated">
        <div class="card__title">
          <h2>${result.stored ? 'Stored' : 'Not stored yet'} — ${result.formId}</h2>
          <span class="muted">${result.channel} release ${result.releaseUuid}</span>
        </div>

        ${result.stored ? html`
          <div class="note">
            <strong>Stored (${result.outcome || 'saved'}).</strong> Imports for this form will use this shape.
          </div>` : empty ? html`
          <div class="note note--warn">
            <strong>This template has no inputs, so it cannot be stored.</strong> That is what a form
            nobody navigated looks like — every imported record would be blank. The server refuses it too.
          </div>` : html`
          <div class="note">Nothing is stored yet. Check the fields below, then store it.</div>`}

        <div class="counts">
          ${this.count('created', result.names.length, 'fields found')}
          ${this.count(result.onOpenErrors.length ? 'error' : 'unchanged', result.onOpenErrors.length, 'on-open errors')}
        </div>

        <h3>Fields this form declares</h3>
        <p class="muted">
          Your spreadsheet columns are mapped onto these names. A column that matches nothing here is
          reported by the import preview and ignored — never written silently.
        </p>
        <div class="names">${result.names.map(name => html`<span class="name">${name}</span>`)}</div>

        ${result.onOpenErrors.length > 0 ? html`
          <h3>What the form could not fill by itself
            <span class="badge badge--warning">${result.onOpenErrors.length}</span></h3>
          <p class="muted">
            These are not failures to fix here. A form fills options and defaults from services that only
            exist on a tablet; whatever it could not do is a field <strong>your file must supply</strong>.
          </p>
          <ul>${result.onOpenErrors.map(message => html`<li class="mono">${message}</li>`)}</ul>` : ''}

        <div class="row" style="margin-top:24px">
          <button class="secondary" @click="${() => { this.result = null }}">Close</button>
          <span class="grow"></span>
          ${result.stored ? '' : html`
            <button class="primary" ?disabled="${empty || !!this.busyFormId}" @click="${() => this.onStore()}">
              ${this.busyFormId ? 'Storing…' : 'Store this template'}
            </button>`}
        </div>
      </div>
    `
  }

  count (kind, value, label) {
    return html`
      <div class="count count--${kind}">
        <div class="count__value">${value || 0}</div>
        <div class="count__label">${label}</div>
      </div>`
  }
}

window.customElements.define('roster-templates-tab', TemplatesTab)
