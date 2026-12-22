import { LitElement, html, css } from 'lit-element'
import { sharedStyles } from './shared-styles.js'
import { parseFile, toStudentRows, guessStudentMapping, problemsToCsv, studentFieldsFor } from '../lib/file-loader.js'
import { postStudents, getAccessIdsDrift, reconcileAccess } from '../lib/api.js'
import { valueMapStyles, distinctValues, renderValueMap } from '../lib/value-map.js'
import './access-update-note.js'

/**
 * The Students tab: upload -> map -> preview -> apply -> deliver. Imports carry an empty `accessUserIds` until the
 * reconciler runs, so delivery (with the drift check) is a visible step. The dry run is not skippable; hard duplicates refuse the batch.
 */
class StudentsTab extends LitElement {
  static get properties () {
    return {
      templateReady: { type: Boolean },
      annexInputNames: { type: Array },
      annexTemplateReady: { type: Boolean },
      serviceAccountReady: { type: Boolean },
      // The identity form's own input names, from GET /roster/templates.
      inputNames: { type: Array },
      // Which inputs take fixed options, and what they are, from GET /roster/templates.
      optionsByInput: { type: Object },
      // Per field, this file value -> the form option it means.
      valueMaps: { type: Object },
      step: { type: String },
      fileName: { type: String },
      sheets: { type: Array },
      sheet: { type: String },
      headers: { type: Array },
      rows: { type: Array },
      mapping: { type: Object },
      fixed: { type: Object },
      extraColumns: { type: Array },
      report: { type: Object },
      result: { type: Object },
      applied: { type: Boolean },
      busy: { type: Boolean },
      error: { type: String },
      drift: { type: Object },
      reconcilePreview: { type: Object },
      reconciled: { type: Object },
      deliveryBusy: { type: Boolean },
      deliveryError: { type: String }
    }
  }

  static get styles () {
    return [sharedStyles, valueMapStyles, css`
      .map-grid { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(180px, 1fr); gap: 12px 18px; align-items: start; }
      .map-grid label { font-size: 13px; font-weight: 500; }
      .chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .chip { font-size: 12px; padding: 4px 9px; border: 1px solid var(--tc-gray-light); border-radius: 12px; background: transparent; color: inherit; }
      .chip[aria-pressed="true"] { border-color: var(--tc-orange); background: #FEF1E7; color: #8A3D00; }
      .drop { border: 2px dashed var(--tc-gray-light); border-radius: 6px; padding: 30px; text-align: center; }
      .drop--over { border-color: var(--tc-orange); background: #FEF7F1; }
      .group-head { grid-column: 1 / -1; margin: 10px 0 0 0; font-size: 12px; text-transform: uppercase;
        letter-spacing: 0.04em; color: var(--tc-gray-dark); }
      @media (max-width: 640px) { .map-grid { grid-template-columns: 1fr; } }
      @media (prefers-color-scheme: dark) {
        .chip[aria-pressed="true"] { background: #35210F; color: #F6B27A; }
        .drop--over { background: #2A1B0E; }
      }
    `]
  }

  constructor () {
    super()
    this.templateReady = false
    this.annexInputNames = []
    this.annexTemplateReady = false
    this.serviceAccountReady = false
    this.inputNames = []
    this.optionsByInput = {}
    this.reset()
    this.drift = null
    this.reconcilePreview = null
    this.reconciled = null
    this.deliveryBusy = false
    this.deliveryError = ''
  }

  reset () {
    this.step = 'upload'
    this.fileName = ''
    this.sheets = []
    this.sheet = ''
    this.headers = []
    this.rows = []
    this.mapping = {}
    this.fixed = {}
    this.valueMaps = {}
    this.extraColumns = []
    this.report = null
    this.result = null
    this.applied = false
    this.busy = false
    this.error = ''
  }

  get fields () { return studentFieldsFor(this.inputNames || [], this.annexInputNames || []) }

  /** True once the operator has mapped something that can only be written to an annex record. */
  get annexFieldsMapped () {
    return this.fields.some(field =>
      field.annex && (this.mapping[field.key] || this.fixed[field.key] !== undefined))
  }

  get unmappedColumns () {
    const used = new Set(Object.values(this.mapping).filter(Boolean))
    return this.headers.filter(header => !used.has(header))
  }

  /** Why the preview cannot run, in the operator's words rather than as a disabled button with no reason. */
  get blockingReason () {
    if (!this.templateReady) {
      return 'No student identity template is stored yet. Generate it on the Templates tab first — the ' +
        'import refuses to invent a record shape.'
    }
    if (!this.serviceAccountReady) {
      return 'This group has no roster import service account, so an imported record would not be ' +
        'attributable to anyone. Install it from the banner above.'
    }
    const missing = this.fields.filter(field =>
      field.required && !this.mapping[field.key] && !this.fixed[field.key])
    if (missing.length > 0) return `Map ${missing.map(field => field.label).join(', ')} to continue.`
    return ''
  }

  get hasErrors () { return !!(this.report && (this.report.errors || []).length > 0) }
  get hasUnsafe () { return !!(this.report && (this.report.unsafe || []).length > 0) }

  async onFile (file) {
    if (!file) return
    this.busy = true
    this.error = ''
    try {
      const { sheets, rowsBySheet, headersBySheet } = await parseFile(file)
      const first = sheets.find(name => (rowsBySheet[name] || []).length > 0) || sheets[0]
      this.fileName = file.name
      this.sheets = sheets
      this._rowsBySheet = rowsBySheet
      this._headersBySheet = headersBySheet
      this.selectSheet(first)
      this.step = 'map'
    } catch (error) {
      this.error = `Could not read that file: ${error.message}`
    } finally {
      this.busy = false
    }
  }

  selectSheet (sheetName) {
    this.sheet = sheetName
    this.headers = this._headersBySheet[sheetName] || []
    this.rows = this._rowsBySheet[sheetName] || []
    this.mapping = guessStudentMapping(this.headers)
    this.fixed = {}
    // Cleared with the sheet: a translation table belongs to the column it was built from.
    this.valueMaps = {}
    this.extraColumns = []
    this.report = null
  }

  toggleExtraColumn (column) {
    this.extraColumns = this.extraColumns.includes(column)
      ? this.extraColumns.filter(existing => existing !== column)
      : [...this.extraColumns, column]
  }

  async send ({ dryRun }) {
    this.busy = true
    this.error = ''
    try {
      const rows = toStudentRows(this.rows, this.mapping, this.fields, this.extraColumns, this.fixed, this.valueMaps)
      const response = await postStudents(rows, { dryRun })
      this.report = response.report || null
      this.result = response
      this.applied = !!response.applied
      this.step = 'report'
      if (response.ok === false && !this.report) {
        this.error = `${response.code || 'Refused'}: ${response.message || 'The server refused the batch.'}`
      }
      // Straight into the delivery question, because that is what an apply leaves unfinished.
      if (this.applied && !response.accessUpdate) await this.checkDrift()
    } catch (error) {
      this.error = error.message
    } finally {
      this.busy = false
    }
  }

  async checkDrift () {
    this.deliveryBusy = true
    this.deliveryError = ''
    try {
      this.drift = await getAccessIdsDrift()
    } catch (error) {
      this.deliveryError = error.message
    } finally {
      this.deliveryBusy = false
    }
  }

  async runReconcile (dryRun) {
    this.deliveryBusy = true
    this.deliveryError = ''
    try {
      const response = await reconcileAccess(dryRun)
      if (dryRun) {
        this.reconcilePreview = response
      } else {
        this.reconciled = response
        this.reconcilePreview = null
        await this.checkDrift()
      }
    } catch (error) {
      this.deliveryError = error.message
    } finally {
      this.deliveryBusy = false
    }
  }

  downloadProblems () {
    const report = this.report || {}
    const problems = [
      ...(report.errors || []).map(problem => ({ ...problem, code: `ERROR:${problem.code}` })),
      ...(report.unsafe || []).map(problem => ({ ...problem, code: `UNSAFE:${problem.code}` })),
      ...(report.warnings || []).map(problem => ({ ...problem, code: `WARNING:${problem.code}` }))
    ]
    const blob = new Blob([problemsToCsv(problems)], { type: 'text/csv' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'roster-problems-students.csv'
    link.click()
    URL.revokeObjectURL(link.href)
  }

  render () {
    return html`
      ${this.renderSteps()}
      ${this.error ? html`<div class="note note--warn"><strong>${this.error}</strong></div>` : ''}
      ${this.step === 'upload' ? this.renderUpload() : ''}
      ${this.step === 'map' ? this.renderMap() : ''}
      ${this.step === 'report' ? this.renderReport() : ''}
      ${this.renderDelivery()}
    `
  }

  renderSteps () {
    const order = ['upload', 'map', 'report']
    const labels = { upload: 'Choose a file', map: 'Map columns', report: 'Review and apply' }
    const current = order.indexOf(this.step)
    return html`
      <div class="steps">
        ${order.map((name, index) => html`
          <div class="step" data-state="${index === current ? 'current' : index < current ? 'done' : 'todo'}">
            <span class="step__dot">${index < current ? '✓' : index + 1}</span>
            <span>${labels[name]}</span>
          </div>
          <span class="muted">→</span>
        `)}
        <div class="step" data-state="${this.applied ? 'current' : 'todo'}">
          <span class="step__dot">4</span><span>Deliver to teachers</span>
        </div>
      </div>
    `
  }

  renderUpload () {
    return html`
      <div class="card">
        <div class="card__title"><h2>Students</h2><span class="muted">CSV or XLSX</span></div>
        <p>
          Import student identities. Each one becomes a real form record owned by the import — teachers
          can read it, and their tablets cannot overwrite it. Nothing is written until you apply, and
          nothing is ever deleted.
        </p>
        ${this.blockingReason && this.step === 'upload' && (!this.templateReady || !this.serviceAccountReady) ? html`
          <div class="note note--warn"><strong>${this.blockingReason}</strong></div>` : ''}
        <div class="drop"
          @dragover="${event => { event.preventDefault(); event.currentTarget.classList.add('drop--over') }}"
          @dragleave="${event => event.currentTarget.classList.remove('drop--over')}"
          @drop="${event => {
            event.preventDefault()
            event.currentTarget.classList.remove('drop--over')
            this.onFile(event.dataTransfer.files[0])
          }}">
          <p>Drop a file here, or choose one.</p>
          <input type="file" accept=".csv,.xlsx,.xls" @change="${event => this.onFile(event.target.files[0])}">
        </div>
        ${this.busy ? html`<p class="muted">Reading…</p>` : ''}
      </div>
    `
  }

  renderMap () {
    const fields = this.fields
    return html`
      <div class="card">
        <div class="card__title">
          <h2>Map columns</h2>
          <span class="muted">${this.fileName} · ${this.rows.length} rows</span>
        </div>

        ${this.sheets.length > 1 ? html`
          <div class="row" style="margin-bottom:18px">
            <div>
              <label class="muted" for="sheet">Worksheet</label><br>
              <select id="sheet" @change="${event => this.selectSheet(event.target.value)}">
                ${this.sheets.map(name => html`
                  <option value="${name}" ?selected="${name === this.sheet}">${name}</option>`)}
              </select>
            </div>
          </div>` : ''}

        <p class="muted">
          These are the fields <strong>this group’s own forms</strong> declare, read from the stored
          templates — not a generic list. A field no form collects is not offered, because mapping a column
          into it would only produce a warning. Fields marked <span class="mono">annex</span> are written to
          the child’s contact record rather than the identity record; that is where the value is stored, and
          changes nothing about how you map it.
        </p>

        ${this.annexFieldsMapped && !this.annexTemplateReady ? html`
          <p class="muted"><strong>No contact-annex template is stored.</strong> The identity fields still
          import; the annex fields are reported and not written until you store
          <span class="mono">student-annex</span> on the Templates tab.</p>` : ''}

        <div class="map-grid">
          ${fields.map(field => this.renderField(field))}
        </div>

        ${this.unmappedColumns.length > 0 ? html`
          <h3 style="margin-top:22px">Other columns</h3>
          <p class="muted">
            Select one to send it under its own name. It is only written if this group’s student forms
            have an input of that name — otherwise the preview says so and it is ignored. Anything you leave alone is not sent.
          </p>
          <div class="chips">
            ${this.unmappedColumns.map(column => html`
              <button class="chip" aria-pressed="${this.extraColumns.includes(column)}"
                @click="${() => this.toggleExtraColumn(column)}">${column}</button>`)}
          </div>` : ''}

        <div class="row" style="margin-top:24px">
          <button class="secondary" @click="${() => this.reset()}">Start over</button>
          <span class="grow"></span>
          ${this.blockingReason ? html`<span class="muted">${this.blockingReason}</span>` : ''}
          <button class="primary" ?disabled="${!!this.blockingReason || this.busy}"
            @click="${() => this.send({ dryRun: true })}">
            ${this.busy ? 'Checking…' : 'Preview changes'}
          </button>
        </div>
      </div>
    `
  }

  /**
   * One field: either a column, or one value typed for every row (files may lack a school or year column). Canonical rows either way.
   */
  renderField (field) {
    const isFixed = this.fixed[field.key] !== undefined
    return html`
      <label for="f-${field.key}">
        ${field.label}${field.required ? html` <span style="color:var(--tc-red-orange)">*</span>` : ''}
        ${field.annex ? html` <span class="mono" style="color:var(--tc-gray-dark)">annex</span>` : ''}
        ${field.hint ? html`<div class="hint">${field.hint}</div>` : ''}
      </label>
      <div>
        <select id="f-${field.key}" @change="${event => this.onFieldSource(field, event.target.value)}">
          <option value="">— not in this file —</option>
          ${this.headers.map(header => html`
            <option value="${header}" ?selected="${!isFixed && this.mapping[field.key] === header}">${header}</option>`)}
          <option value="__fixed__" ?selected="${isFixed}">— same value for every row —</option>
        </select>
        ${isFixed ? html`
          <input type="text" style="margin-top:6px;width:100%" .value="${this.fixed[field.key]}"
            placeholder="Value for all ${this.rows.length} rows"
            @input="${event => { this.fixed = { ...this.fixed, [field.key]: event.target.value } }}">` : ''}
        ${this.renderValueMap(field)}
      </div>
    `
  }

  /** The options the form accepts for a field, or `[]` when it takes free text. */
  optionsFor (fieldKey) {
    return (this.optionsByInput || {})[fieldKey] || []
  }

  /** The distinct values a mapped column actually contains, in first-seen order. */
  distinctValues (fieldKey) {
    return distinctValues(this.rows, {
      column: this.mapping[fieldKey],
      fixedValue: this.fixed[fieldKey]
    })
  }

  /** Translate this file's vocabulary into the form's. Shared with every other import tab. */
  renderValueMap (field) {
    return renderValueMap({
      options: this.optionsFor(field.key),
      values: this.distinctValues(field.key),
      chosen: this.valueMaps[field.key] || {},
      onChange: (value, target) => this.onValueMap(field.key, value, target)
    })
  }

  onValueMap (fieldKey, sourceValue, target) {
    const forField = { ...(this.valueMaps[fieldKey] || {}), [sourceValue]: target }
    this.valueMaps = { ...this.valueMaps, [fieldKey]: forField }
  }

  onFieldSource (field, value) {
    const fixed = { ...this.fixed }
    if (value === '__fixed__') {
      fixed[field.key] = fixed[field.key] || ''
      this.fixed = fixed
      // Clear the column, so the screen cannot show a column while sending a literal.
      this.mapping = { ...this.mapping, [field.key]: '' }
      return
    }
    delete fixed[field.key]
    this.fixed = fixed
    this.mapping = { ...this.mapping, [field.key]: value }
  }

  renderReport () {
    const report = this.report || {}
    const result = this.result || {}
    return html`
      <div class="card">
        <div class="card__title">
          <h2>${this.applied ? 'Applied' : 'Preview'}</h2>
          <span class="muted">${this.rows.length} rows from ${this.fileName}</span>
        </div>

        ${this.applied ? html`
          <div class="note">
            <strong>Written.</strong> ${result.written} document(s), run
            <span class="mono">${result.importRunId}</span>.
            ${result.deliveryNote ? html`<br>${result.deliveryNote}` : ''}
          </div>
          ${result.accessUpdate ? html`<roster-access-update-note .accessUpdate="${result.accessUpdate}"
            @access-update-finished="${() => this.checkDrift()}"></roster-access-update-note>` : ''}`
          : html`<div class="note">Nothing has been written yet. This is what would happen.</div>`}

        <div class="counts">
          ${this.count('created', report.created, 'new')}
          ${this.count('updated', report.updated, 'changed')}
          ${this.count('unchanged', report.unchanged, 'already correct')}
          ${this.count('error', (report.errors || []).length, 'errors')}
          ${this.count('unchanged', (report.warnings || []).length, 'warnings')}
        </div>

        ${this.renderFixedSummary()}


        ${this.hasErrors ? html`
          <div class="note note--warn">
            <strong>These rows cannot be applied.</strong> Duplicate identities refuse the whole batch on
            purpose — merging two children after the fact means re-attributing their records, and that
            cannot be undone. The line numbers are the lines in your spreadsheet.
          </div>` : ''}

        ${this.renderDiffs(report)}
        ${this.renderProblems('Errors', report.errors, 'error')}
        ${this.renderProblems('Needs an explicit decision', report.unsafe, 'unsafe')}
        ${this.renderProblems('Warnings', report.warnings, 'warning')}

        <div class="row" style="margin-top:24px">
          <button class="secondary" @click="${() => { this.step = 'map' }}">Back to mapping</button>
          ${(report.errors || []).length + (report.unsafe || []).length + (report.warnings || []).length > 0 ? html`
            <button class="secondary" @click="${() => this.downloadProblems()}">Download problem rows</button>` : ''}
          <span class="grow"></span>
          ${this.applied ? html`
            <button class="primary" @click="${() => this.reset()}">Import another file</button>` : html`
            <button class="primary" ?disabled="${this.hasErrors || this.hasUnsafe || this.busy}"
              @click="${() => this.send({ dryRun: false })}">
              ${this.busy ? 'Applying…' : 'Apply — write these records'}
            </button>`}
        </div>
      </div>
    `
  }

  /**
   * The values that came from the screen rather than the file, stated on the report because they apply to every row at once.
   */
  renderFixedSummary () {
    const entries = Object.entries(this.fixed).filter(([, value]) => value !== '')
    if (entries.length === 0) return ''
    const labels = new Map(this.fields.map(field => [field.key, field.label]))
    return html`
      <div class="note note--warn">
        <strong>Typed in, not from the file — applied to all ${this.rows.length} rows:</strong>
        ${entries.map(([key, value]) => html`
          <br><span class="mono">${labels.get(key) || key} = ${value}</span>`)}
      </div>`
  }

  /**
   * Field-by-field, before anything is written.
   *
   * The counts alone are not enough: a file whose name column is bound to the wrong column reports
   * "already correct" and is indistinguishable from a clean re-import.
   */
  renderDiffs (report) {
    const diffs = report.diffs || []
    if (diffs.length === 0) return ''
    return html`
      <h3>${this.applied ? 'What changed' : 'What would change'} <span class="badge">${report.diffCount}</span></h3>
      <div class="scroll-x">
        <table>
          <thead>
            <tr><th>Line</th><th></th><th>Student</th><th>SIS id</th><th>Field</th><th>From</th><th>To</th></tr>
          </thead>
          <tbody>
            ${diffs.map(diff => diff.kind === 'created'
              ? html`
                <tr>
                  <td class="mono">${diff.sourceLine !== undefined ? diff.sourceLine : '—'}</td>
                  <td><span class="badge">new</span></td>
                  <td>${diff.name}</td>
                  <td class="mono">${diff.sourcedId}</td>
                  <td colspan="3" class="muted">new identity record</td>
                </tr>`
              : (diff.changes || []).map((change, index) => html`
                <tr>
                  <td class="mono">${index === 0 && diff.sourceLine !== undefined ? diff.sourceLine : ''}</td>
                  <td>${index === 0 ? html`<span class="badge badge--unsafe">edit</span>` : ''}</td>
                  <td>${index === 0 ? diff.name : ''}</td>
                  <td class="mono">${index === 0 ? diff.sourcedId : ''}</td>
                  <td class="mono">${change.field}</td>
                  <td class="mono muted">${this.showValue(change.from)}</td>
                  <td class="mono">${this.showValue(change.to)}</td>
                </tr>`))}
          </tbody>
        </table>
      </div>
      ${report.diffCount > diffs.length ? html`
        <p class="muted">Showing the first ${diffs.length} of ${report.diffCount} changes.</p>` : ''}
    `
  }

  /**
   * Delivery: the step that decides whether records reach a tablet; shown always, since drift is a standing property of the group.
   */
  renderDelivery () {
    const drift = this.drift
    // The check reports `findings`; the reconcile reports `drifted`. Same rows, two callers.
    const findings = drift ? (drift.findings || []) : []
    const preview = this.reconcilePreview
    return html`
      <div class="card">
        <div class="card__title">
          <h2>Delivery to teachers</h2>
          <span class="muted">ACCESS_IDS_DRIFT</span>
        </div>
        <p>
          Importing a student writes the record; it does not decide who receives it. That comes from the
          classes each child is enrolled in, recomputed here. Until this runs, imported identities are
          correct and reach nobody.
        </p>

        ${this.deliveryError ? html`<div class="note note--warn"><strong>${this.deliveryError}</strong></div>` : ''}

        ${drift ? html`
          <div class="counts">
            ${this.count('unchanged', drift.checked, 'identity records')}
            ${this.count(drift.checked > 0 && drift.cases === 0 ? 'error' : 'unchanged', drift.cases, 'classes read')}
            ${this.count(findings.length ? 'error' : 'unchanged', findings.length, 'need delivery')}
          </div>
          ${drift.checked === 0 ? html`
            <div class="note note--warn">
              <strong>There are no identity records in this group yet</strong>, so this check cannot tell
              you anything. Import students first.
            </div>`
            : drift.cases === 0 ? html`
            <div class="note note--warn">
              <strong>${drift.checked} identity record(s), and no classes — so every one of them reaches
              nobody.</strong>
              Delivery is computed from enrolment: a record is sent to the teachers of the classes the
              child is in. With no classes in this group there is nothing to compute, and there is no
              drift to report — <em>not</em> because delivery is finished, but because the question has no
              answer yet. Import classes (and the teachers they name) and run this again.
            </div>`
            : findings.length === 0 ? html`
            <div class="note"><strong>Delivery is up to date.</strong> Every record reaches exactly the
            teachers its classes imply.</div>`
            : html`
            <div class="note note--warn">
              <strong>${findings.length} record(s) do not reach the right people.</strong>
              A missing id means an assigned teacher never receives that child — silently. It shows up on
              the tablet as the child simply not being there.
            </div>
            ${this.renderDriftTable(findings)}`}
          ${(drift.unknownStudents || []).length > 0 ? html`
            <p class="muted">
              ${drift.unknownStudents.length} enrolment(s) name a student record that does not exist.
              Those classes point at nothing.
            </p>` : ''}` : ''}

        ${preview ? html`
          <div class="note">
            <strong>Preview.</strong> ${(preview.drifted || []).length} record(s) would be rewritten.
            Nothing has changed yet.
          </div>` : ''}

        ${this.reconciled ? html`
          <div class="note">
            <strong>Delivered.</strong> ${this.reconciled.written || 0} record(s) rewritten.
            ${this.reconciled.revocationNote ? html`<br>⚠️ ${this.reconciled.revocationNote}` : ''}
          </div>` : ''}

        <div class="row" style="margin-top:18px">
          <button class="secondary" ?disabled="${this.deliveryBusy}" @click="${() => this.checkDrift()}">
            ${this.deliveryBusy ? 'Checking…' : 'Check delivery'}
          </button>
          <button class="secondary" ?disabled="${this.deliveryBusy}" @click="${() => this.runReconcile(true)}">
            Preview delivery changes
          </button>
          <span class="grow"></span>
          <button class="primary" ?disabled="${this.deliveryBusy || !preview}"
            @click="${() => this.runReconcile(false)}"
            title="${preview ? '' : 'Preview first.'}">
            ${this.deliveryBusy ? 'Working…' : 'Apply delivery'}
          </button>
        </div>
      </div>
    `
  }

  renderDriftTable (drifted) {
    return html`
      <div class="scroll-x">
        <table>
          <thead>
            <tr><th>Record</th><th>Never reaches</th><th>Still reaches, should not</th></tr>
          </thead>
          <tbody>
            ${drifted.slice(0, 200).map(entry => html`
              <tr>
                <td class="mono">${entry.sisId || entry._id}</td>
                <td class="mono">${(entry.missing || []).join(', ') || '—'}</td>
                <td class="mono">${(entry.extra || []).join(', ') || '—'}</td>
              </tr>`)}
          </tbody>
        </table>
      </div>
      ${drifted.length > 200 ? html`<p class="muted">Showing the first 200 of ${drifted.length}.</p>` : ''}
    `
  }

  showValue (value) {
    if (value === undefined || value === '') return '—'
    return typeof value === 'object' ? JSON.stringify(value) : String(value)
  }

  count (kind, value, label) {
    return html`
      <div class="count count--${kind}">
        <div class="count__value">${value || 0}</div>
        <div class="count__label">${label}</div>
      </div>`
  }

  renderProblems (title, problems, kind) {
    if (!problems || problems.length === 0) return ''
    return html`
      <h3>${title} <span class="badge badge--${kind}">${problems.length}</span></h3>
      <div class="scroll-x">
        <table>
          <thead>
            <tr><th>Line</th><th>Field</th><th>Value</th><th>What is wrong</th><th>Code</th></tr>
          </thead>
          <tbody>
            ${problems.slice(0, 200).map(problem => html`
              <tr>
                <td class="mono">${problem.sourceSheet ? `${problem.sourceSheet}:` : ''}${problem.sourceLine !== undefined ? problem.sourceLine : '—'}</td>
                <td>${problem.field || '—'}</td>
                <td class="mono">${problem.value === undefined ? '' : problem.value}</td>
                <td>${problem.message}</td>
                <td class="mono muted">${problem.code}</td>
              </tr>`)}
          </tbody>
        </table>
      </div>
      ${problems.length > 200 ? html`
        <p class="muted">Showing the first 200 of ${problems.length}. Download the full list to see them all.</p>` : ''}
    `
  }
}

window.customElements.define('roster-students-tab', StudentsTab)
