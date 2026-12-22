import { LitElement, html, css } from 'lit-element'
import { sharedStyles } from './shared-styles.js'
import { parseFile, toCanonicalRows, guessMapping, problemsToCsv, ORG_FIELDS } from '../lib/file-loader.js'
import { postEntity } from '../lib/api.js'

/**
 * The Schools tab: upload -> map -> dry run -> apply.
 *
 * Dry run is mandatory (the server defaults to it too); applying is a second explicit request offered only after a clean dry run.
 */
class SchoolsTab extends LitElement {
  static get properties () {
    return {
      step: { type: String },
      levels: { type: Array },
      levelIndex: { type: Number },
      fileName: { type: String },
      sheets: { type: Array },
      sheet: { type: String },
      headers: { type: Array },
      rows: { type: Array },
      mapping: { type: Object },
      fixed: { type: Object },
      metadataColumns: { type: Array },
      report: { type: Object },
      applied: { type: Boolean },
      wouldChange: { type: Boolean },
      busy: { type: Boolean },
      error: { type: String }
    }
  }

  static get styles () {
    return [sharedStyles, css`
      .map-grid { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(180px, 1fr); gap: 12px 18px; align-items: start; }
      .map-grid label { font-size: 13px; font-weight: 500; }
      .map-grid .hint { font-size: 12px; color: var(--tc-gray-dark); font-weight: 400; }
      .chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .chip { font-size: 12px; padding: 4px 9px; border: 1px solid var(--tc-gray-light); border-radius: 12px; background: transparent; color: inherit; }
      .chip[aria-pressed="true"] { border-color: var(--tc-orange); background: #FEF1E7; color: #8A3D00; }
      .drop { border: 2px dashed var(--tc-gray-light); border-radius: 6px; padding: 30px; text-align: center; }
      .drop--over { border-color: var(--tc-orange); background: #FEF7F1; }
      @media (max-width: 640px) { .map-grid { grid-template-columns: 1fr; } }
      @media (prefers-color-scheme: dark) {
        .chip[aria-pressed="true"] { background: #35210F; color: #F6B27A; }
        .drop--over { background: #2A1B0E; }
      }
    `]
  }

  constructor () {
    super()
    this.reset()
    // Levels come from GET /status (the group's own `locationsLevels`), never a constant: the server derives the parent level from the stored array.
    this.levels = []
    // null means "not chosen yet"; the effective default is the deepest level, which is what a
    // schools file almost always is.
    this.levelIndex = null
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
    this.metadataColumns = []
    this.report = null
    this.applied = false
    this.wouldChange = true
    this.busy = false
    this.error = ''
  }

  get effectiveLevelIndex () {
    const levels = this.levels || []
    if (this.levelIndex !== null && this.levelIndex >= 0 && this.levelIndex < levels.length) {
      return this.levelIndex
    }
    return Math.max(0, levels.length - 1)
  }

  get level () { return (this.levels || [])[this.effectiveLevelIndex] || '' }

  /**
   * The level `parentSourcedId` must point at.
   *
   * Computed as the server does, `levels[indexOf(level) - 1]`, and resolved against the stored list (by `sisId`, else node `id`).
   */
  get parentLevel () {
    const index = this.effectiveLevelIndex
    return index > 0 ? this.levels[index - 1] : ''
  }

  get unmappedColumns () {
    const used = new Set(Object.values(this.mapping).filter(Boolean))
    return this.headers.filter(header => !used.has(header))
  }

  get canDryRun () { return !this.blockingReason }

  /**
   * Why the preview cannot run yet, in the operator's words.
   *
   * A missing parent column is included: below the top level every row would come back PARENT_NOT_FOUND.
   */
  get blockingReason () {
    if ((this.levels || []).length === 0) {
      return 'This group has no location levels yet, so there is nothing to import into.'
    }
    const missing = ORG_FIELDS.filter(field =>
      field.required && !this.mapping[field.key] && !this.fixed[field.key])
    if (missing.length > 0) {
      return `Map ${missing.map(field => field.label).join(' and ')} to continue.`
    }
    if (this.parentLevel && !this.mapping.parentSourcedId && !this.fixed.parentSourcedId) {
      return `${this.level} sits under ${this.parentLevel}, so every row needs a parent id column.`
    }
    return ''
  }

  get hasErrors () {
    return !!(this.report && this.report.errors && this.report.errors.length > 0)
  }

  get hasUnsafe () {
    return !!(this.report && this.report.unsafe && this.report.unsafe.length > 0)
  }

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
    this.mapping = this.guess()
    this.fixed = {}
    this.metadataColumns = []
    this.report = null
  }

  /** Mapping guessed from the headers for `level` and `parentLevel`; kept as `_guess`. */
  guess () {
    this._guess = guessMapping(this.headers, { level: this.level, parentLevel: this.parentLevel })
    return this._guess
  }

  /**
   * Set the level index, and redo the guess while the mapping still equals the last guess.
   * @param {number} index - position in `levels`
   */
  onLevel (index) {
    const untouched = JSON.stringify(this.mapping) === JSON.stringify(this._guess)
    this.levelIndex = index
    if (untouched && this.headers.length) this.mapping = this.guess()
  }

  toggleMetadataColumn (column) {
    this.metadataColumns = this.metadataColumns.includes(column)
      ? this.metadataColumns.filter(existing => existing !== column)
      : [...this.metadataColumns, column]
  }

  async send ({ dryRun }) {
    this.busy = true
    this.error = ''
    try {
      const rows = toCanonicalRows(this.rows, this.mapping, this.level, this.metadataColumns, this.fixed)
      const response = await postEntity('org', rows, { dryRun, reconcile: 'additive' })
      this.report = response.report || null
      this.applied = !!response.applied
      // The server tells us whether applying would write. Without this the tab offers "Apply these
      // changes" for a batch that is entirely `unchanged`, the request succeeds, writes nothing, and
      // the screen does not visibly move -- which reads as a broken button.
      this.wouldChange = response.changed !== false
      this.step = 'report'
      if (response.ok === false && !this.report) {
        this.error = response.message || 'The server refused the batch.'
      }
    } catch (error) {
      this.error = error.message
    } finally {
      this.busy = false
    }
  }

  downloadProblems () {
    const problems = [
      ...(this.report.errors || []).map(p => ({ ...p, code: `ERROR:${p.code}` })),
      ...(this.report.unsafe || []).map(p => ({ ...p, code: `UNSAFE:${p.code}` })),
      ...(this.report.warnings || []).map(p => ({ ...p, code: `WARNING:${p.code}` }))
    ]
    const blob = new Blob([problemsToCsv(problems)], { type: 'text/csv' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `roster-problems-${this.level.toLowerCase()}.csv`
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
          ${index < order.length - 1 ? html`<span class="muted">→</span>` : ''}
        `)}
      </div>
    `
  }

  renderUpload () {
    return html`
      <div class="card">
        <div class="card__title"><h2>Schools</h2><span class="muted">CSV or XLSX</span></div>
        <p>
          Import the geographic hierarchy — regions, districts, schools. Nothing is sent anywhere until
          you choose to, and the first send is always a preview that writes nothing.
        </p>
        <div class="drop"
          @dragover="${e => { e.preventDefault(); e.currentTarget.classList.add('drop--over') }}"
          @dragleave="${e => e.currentTarget.classList.remove('drop--over')}"
          @drop="${e => { e.preventDefault(); e.currentTarget.classList.remove('drop--over'); this.onFile(e.dataTransfer.files[0]) }}">
          <p>Drop a file here, or choose one.</p>
          <input type="file" accept=".csv,.xlsx,.xls"
            @change="${e => this.onFile(e.target.files[0])}">
        </div>
        ${this.busy ? html`<p class="muted">Reading…</p>` : ''}
      </div>
    `
  }

  renderMap () {
    return html`
      <div class="card">
        <div class="card__title">
          <h2>Map columns</h2>
          <span class="muted">${this.fileName} · ${this.rows.length} rows</span>
        </div>

        <div class="row" style="margin-bottom:18px">
          ${this.sheets.length > 1 ? html`
            <div>
              <label class="muted" for="sheet">Worksheet</label><br>
              <select id="sheet" @change="${e => this.selectSheet(e.target.value)}">
                ${this.sheets.map(name => html`<option value="${name}" ?selected="${name === this.sheet}">${name}</option>`)}
              </select>
            </div>` : ''}
          <div>
            <label class="muted" for="level">These rows describe</label><br>
            <select id="level" @change="${e => this.onLevel(Number(e.target.value))}">
              ${(this.levels || []).map((level, index) => html`
                <option value="${index}" ?selected="${index === this.effectiveLevelIndex}">${level}</option>`)}
            </select>
            <div class="hint">
              ${this.parentLevel
                ? html`Each row's parent id must name a <strong>${this.parentLevel}</strong>.`
                : html`${this.level} is the top level, so rows have no parent.`}
            </div>
          </div>
        </div>

        <div class="map-grid">
          ${ORG_FIELDS.map(field => this.renderField(field))}
        </div>

        ${this.unmappedColumns.length > 0 ? html`
          <h3 style="margin-top:22px">Carry other columns through as metadata</h3>
          <p class="muted">
            Anything you select is stored on the location node. Anything you leave alone is ignored, and
            the preview will say so rather than importing it quietly.
          </p>
          <div class="chips">
            ${this.unmappedColumns.map(column => html`
              <button class="chip" aria-pressed="${this.metadataColumns.includes(column)}"
                @click="${() => this.toggleMetadataColumn(column)}">${column}</button>`)}
          </div>` : ''}

        <div class="row" style="margin-top:24px">
          <button class="secondary" @click="${() => { this.reset() }}">Start over</button>
          <span class="grow"></span>
          ${this.blockingReason ? html`<span class="muted">${this.blockingReason}</span>` : ''}
          <button class="primary" ?disabled="${!this.canDryRun || this.busy}"
            @click="${() => this.send({ dryRun: true })}">
            ${this.busy ? 'Checking…' : 'Preview changes'}
          </button>
        </div>
      </div>
    `
  }

  renderReport () {
    const report = this.report || {}
    return html`
      <div class="card">
        <div class="card__title">
          <h2>${this.applied ? 'Applied' : 'Preview'}</h2>
          <span class="muted">${this.level} · ${this.rows.length} rows from ${this.fileName}</span>
        </div>

        ${this.applied ? html`
          <div class="note"><strong>Written.</strong> The location list has been updated.</div>`
          : !this.wouldChange && !this.hasErrors ? html`
          <div class="note">
            <strong>Already up to date.</strong> Every row matches what is stored — including the
            names — so there is nothing to apply. If you expected names to change, the Name column is
            probably mapped to the wrong column: go back and check it against the list below.
          </div>`
          : html`
          <div class="note">Nothing has been written yet. This is what would change.</div>`}

        ${this.renderFixedSummary()}

        <div class="counts">
          ${this.count('created', report.created, 'new')}
          ${this.count('updated', report.updated, 'changed')}
          ${this.count('unchanged', report.unchanged, 'already correct')}
          ${this.count('unchanged', report.skipped, 'skipped')}
          ${this.count('error', (report.errors || []).length, 'errors')}
        </div>

        ${this.hasErrors ? html`
          <div class="note note--warn">
            <strong>These rows cannot be applied.</strong> Fix them in the file and upload it again —
            the line numbers below are the lines in your spreadsheet.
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
          ${this.applied || (!this.wouldChange && !this.hasErrors) ? html`
            <button class="primary" @click="${() => this.reset()}">Import another file</button>` : html`
            <button class="primary"
              ?disabled="${this.hasErrors || this.hasUnsafe || this.busy}"
              @click="${() => this.send({ dryRun: false })}">
              ${this.busy ? 'Applying…' : 'Apply these changes'}
            </button>`}
        </div>

        ${!this.applied && this.hasUnsafe ? html`
          <p class="muted" style="margin-top:10px">
            Rows marked <span class="badge badge--unsafe">unsafe</span> are valid but would move existing
            records. Those go through the transfer endpoint, not an import.
          </p>` : ''}
      </div>
    `
  }

  /**
   * Exactly what would change, field by field, before anything is written.
   *
   * Counts alone are not enough: a mis-bound Name column reads "already correct", so the field diffs are the check.
   */
  renderDiffs (report) {
    const diffs = report.diffs || []
    if (diffs.length === 0) return ''
    return html`
      <h3>
        ${this.applied ? 'What changed' : 'What would change'}
        <span class="badge">${report.diffCount}</span>
      </h3>
      <div class="scroll-x">
        <table>
          <thead>
            <tr><th>Line</th><th></th><th>${this.level}</th><th>Under</th><th>Field</th><th>From</th><th>To</th></tr>
          </thead>
          <tbody>
            ${diffs.map(diff => diff.kind === 'created'
              ? html`
                <tr>
                  <td class="mono">${diff.sourceLine !== undefined ? diff.sourceLine : '—'}</td>
                  <td><span class="badge">new</span></td>
                  <td>${diff.name}</td>
                  <td class="muted">${diff.parentLabel || '—'}</td>
                  <td colspan="3" class="muted">created with id ${diff.sourcedId}</td>
                </tr>`
              : diff.changes.map((change, index) => html`
                <tr>
                  <td class="mono">${index === 0 && diff.sourceLine !== undefined ? diff.sourceLine : ''}</td>
                  <td>${index === 0 ? html`<span class="badge badge--unsafe">edit</span>` : ''}</td>
                  <td>${index === 0 ? diff.name : ''}</td>
                  <td class="muted">${index === 0 ? (diff.parentLabel || '—') : ''}</td>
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

  showValue (value) {
    if (value === undefined) return '—'
    return typeof value === 'object' ? JSON.stringify(value) : String(value)
  }

  /**
   * One field: either a column, or the same value typed once for every row.
   *
   * The fixed option is what makes one-file-per-district work: such a file names the district nowhere,
   * so the parent id is not a column that exists to be mapped.
   */
  renderField (field) {
    const isFixed = this.fixed[field.key] !== undefined
    return html`
      <label for="f-${field.key}">
        ${field.label}${field.required ? html` <span style="color:var(--tc-red-orange)">*</span>` : ''}
        ${this.fieldHint(field) ? html`<div class="hint">${this.fieldHint(field)}</div>` : ''}
      </label>
      <div>
        <select id="f-${field.key}" @change="${e => this.onFieldSource(field, e.target.value)}">
          <option value="">— not in this file —</option>
          ${this.headers.map(header => html`
            <option value="${header}" ?selected="${!isFixed && this.mapping[field.key] === header}">${header}</option>`)}
          <option value="__fixed__" ?selected="${isFixed}">— same value for every row —</option>
        </select>
        ${isFixed ? html`
          <input type="text" style="margin-top:6px;width:100%" .value="${this.fixed[field.key]}"
            placeholder="Value for all ${this.rows.length} rows"
            @input="${e => { this.fixed = { ...this.fixed, [field.key]: e.target.value } }}">` : ''}
      </div>
    `
  }

  onFieldSource (field, value) {
    const fixed = { ...this.fixed }
    if (value === '__fixed__') {
      fixed[field.key] = fixed[field.key] || ''
      this.fixed = fixed
      this.mapping = { ...this.mapping, [field.key]: '' }
      return
    }
    delete fixed[field.key]
    this.fixed = fixed
    this.mapping = { ...this.mapping, [field.key]: value }
  }

  /**
   * Values that came from the screen rather than the file.
   *
   * On the report because they apply to every row at once: a parent id typed once puts the whole file
   * under one node, and unlike a mis-mapped column there is no odd-looking row to notice it by.
   */
  renderFixedSummary () {
    const entries = Object.entries(this.fixed).filter(([, value]) => value !== '')
    if (entries.length === 0) return ''
    const labels = new Map(ORG_FIELDS.map(field => [field.key, field.label]))
    return html`
      <div class="note note--warn">
        <strong>Typed in, not from the file — applied to all ${this.rows.length} rows:</strong>
        ${entries.map(([key, value]) => html`
          <br><span class="mono">${labels.get(key) || key} = ${value}</span>`)}
      </div>`
  }

  /** Field hints that depend on the chosen level, so the parent field names a real level. */
  fieldHint (field) {
    if (field.key === 'parentSourcedId') {
      return this.parentLevel
        ? `The ${this.parentLevel} id, matched against this group's location list — its SIS id, or ` +
          `the node's own id if it has none. Not created if missing: the row is reported instead.`
        : `${this.level} is the top level of this list, so leave this unmapped.`
    }
    return field.hint
  }

  count (kind, value, label) {
    return html`
      <div class="count count--${kind}">
        <div class="count__value">${value || 0}</div>
        <div class="count__label">${label}</div>
      </div>
    `
  }

  renderProblems (title, problems, kind) {
    if (!problems || problems.length === 0) return ''
    return html`
      <h3>${title} <span class="badge badge--${kind}">${problems.length}</span></h3>
      <div class="scroll-x">
        <table>
          <thead>
            <tr><th>Line</th><th>Column</th><th>Value</th><th>What is wrong</th><th>Code</th></tr>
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

window.customElements.define('roster-schools-tab', SchoolsTab)
