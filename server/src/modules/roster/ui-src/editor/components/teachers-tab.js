import { LitElement, html, css } from 'lit-element'
import { sharedStyles } from './shared-styles.js'
import { parseFile, toMappedRows, guessTeacherMapping, problemsToCsv, teacherFieldsFor, teacherImportOptions } from '../lib/file-loader.js'
import { postTeachers } from '../lib/api.js'
import { valueMapStyles, distinctValues, renderValueMap } from '../lib/value-map.js'
import './access-update-note.js'

/**
 * The Teachers tab: upload -> map -> preview -> apply. The only screen that can issue credentials, so it is opt-in:
 * accounts are off by default (she claims her profile on her own tablet); turning them on requires username and password columns,
 * the preview names every account, and issued passwords are shown once.
 */
class TeachersTab extends LitElement {
  static get properties () {
    return {
      templateReady: { type: Boolean },
      serviceAccountReady: { type: Boolean },
      inputNames: { type: Array },
      optionsByInput: { type: Object },
      // Per field, this file value -> the form option it means.
      valueMaps: { type: Object },
      claimFieldConfigured: { type: Boolean },
      claimField: { type: String },
      // The choice this whole screen turns on.
      createAccounts: { type: Boolean },
      trustState: { type: String },
      // Sync for the people in this file (teacher-scope.js): default | assignment | location.
      syncMode: { type: String },
      addLocations: { type: Boolean },
      step: { type: String },
      fileName: { type: String },
      sheets: { type: Array },
      sheet: { type: String },
      headers: { type: Array },
      rows: { type: Array },
      mapping: { type: Object },
      fixed: { type: Object },
      report: { type: Object },
      result: { type: Object },
      applied: { type: Boolean },
      busy: { type: Boolean },
      error: { type: String },
      acknowledged: { type: Boolean }
    }
  }

  static get styles () {
    return [sharedStyles, valueMapStyles, css`
      .map-grid { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(180px, 1fr); gap: 12px 18px; align-items: start; }
      .map-grid label { font-size: 13px; font-weight: 500; }
      .drop { border: 2px dashed var(--tc-gray-light); border-radius: 6px; padding: 30px; text-align: center; }
      .drop--over { border-color: var(--tc-orange); background: #FEF7F1; }
      .mode { border: 1px solid var(--tc-gray-light); border-radius: 6px; padding: 14px 16px; margin: 14px 0; }
      .mode--on { border-color: var(--tc-red-orange); }
      .mode__head { display: flex; align-items: center; gap: 10px; font-weight: 500; }
      .creds { border: 2px solid var(--tc-red-orange); border-radius: 6px; padding: 12px 14px; }
      @media (max-width: 640px) { .map-grid { grid-template-columns: 1fr; } }
      @media (prefers-color-scheme: dark) { .drop--over { background: #2A1B0E; } }
    `]
  }

  constructor () {
    super()
    this.templateReady = false
    this.serviceAccountReady = false
    this.inputNames = []
    this.optionsByInput = {}
    this.claimFieldConfigured = false
    this.claimField = ''
    // The safe mode is the one you get by changing nothing. Trust matches the server's own default:
    // an imported teacher is trusted (owner, 2026-11-04).
    this.createAccounts = false
    this.trustState = 'trusted'
    this.syncMode = 'default'
    this.addLocations = false
    this.reset()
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
    this.report = null
    this.result = null
    this.applied = false
    this.busy = false
    this.error = ''
    this.acknowledged = false
  }

  get fields () {
    return teacherFieldsFor(this.inputNames || [], { requireLogin: this.createAccounts })
  }

  get blockingReason () {
    if (!this.templateReady) {
      return 'No user-profile template is stored yet. Generate it on the Templates tab first — the import ' +
        'refuses to invent a record shape.'
    }
    if (!this.serviceAccountReady) {
      return 'This group has no roster import service account, so an imported profile would not be ' +
        'attributable to anyone.'
    }
    const missing = this.fields.filter(field =>
      field.required && !this.mapping[field.key] && !this.fixed[field.key])
    if (missing.length > 0) return `Map ${missing.map(field => field.label).join(', ')} to continue.`
    return ''
  }

  get hasErrors () { return !!(this.report && (this.report.errors || []).length > 0) }
  get hasUnsafe () { return !!(this.report && (this.report.unsafe || []).length > 0) }

  /** The options sent to the server, derived from the screen so the two can never disagree. */
  // Owner, 2026-11-04: logins this import creates are trusted; without logins the operator chooses.
  get options () {
    return teacherImportOptions(this)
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
    this.mapping = guessTeacherMapping(this.headers)
    this.fixed = {}
    // Cleared with the sheet: a translation table belongs to the column it was built from.
    this.valueMaps = {}
    this.report = null
  }

  /**
   * Changing the mode invalidates the preview.
   *
   * Not cosmetic: a preview run with accounts off says "no logins", and leaving it on screen while the box
   * is now ticked would have somebody apply credentials against a report that promised none.
   */
  setCreateAccounts (on) {
    this.createAccounts = on
    this.report = null
    this.result = null
    this.acknowledged = false
    if (this.step === 'report') this.step = 'map'
  }

  /** Same reason as `setCreateAccounts`: the preview on screen promised the other trust state. */
  setTrustState (state) {
    this.trustState = state
    this.report = null
    this.result = null
    if (this.step === 'report') this.step = 'map'
  }

  /** Same reason as `setCreateAccounts`: the preview on screen was computed for the other Sync choice. */
  setSyncMode (mode) {
    this.syncMode = mode
    this.report = null
    this.result = null
    if (this.step === 'report') this.step = 'map'
  }

  setAddLocations (on) {
    this.addLocations = on
    this.report = null
    this.result = null
    if (this.step === 'report') this.step = 'map'
  }

  async send ({ dryRun }) {
    this.busy = true
    this.error = ''
    try {
      const rows = toMappedRows(this.rows, this.mapping, this.fields, [], this.fixed, this.valueMaps)
      const response = await postTeachers(rows, Object.assign({ dryRun }, this.options))
      this.report = response.report || null
      this.result = response
      this.applied = !!response.applied
      this.step = 'report'
      if (response.ok === false && !this.report) {
        this.error = `${response.code || 'Refused'}: ${response.message || 'The server refused the batch.'}`
      }
    } catch (error) {
      this.error = error.message
    } finally {
      this.busy = false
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
    link.download = 'roster-problems-teachers.csv'
    link.click()
    URL.revokeObjectURL(link.href)
  }

  /**
   * The issued credentials as a CSV.
   *
   * Offered because the alternative is transcribing them from the screen, which is worse: it takes long
   * enough that somebody closes the tab first, and there is no second copy anywhere.
   */
  downloadCredentials () {
    const issued = (this.result || {}).issuedCredentials || []
    const escape = value => `"${String(value === undefined ? '' : value).replace(/"/g, '""')}"`
    const csv = [
      ['sourcedId', 'username', 'first_password'].join(','),
      ...issued.map(c => [c.sourcedId, c.username, c.password].map(escape).join(','))
    ].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'teacher-first-passwords.csv'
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

  /**
   * The mode switch, shown on every step before the report.
   *
   * On the upload step as well as the mapping step on purpose: which columns the file needs depends on
   * this answer, and finding that out after choosing a file means going back for a different one.
   */
  renderMode () {
    return html`
      <div class="mode ${this.createAccounts ? 'mode--on' : ''}">
        <label class="mode__head">
          <input type="checkbox" .checked="${this.createAccounts}"
            @change="${event => this.setCreateAccounts(event.target.checked)}">
          Create an account for each teacher, from a username and password column
        </label>
        ${this.createAccounts ? html`
          <p class="muted" style="margin:10px 0 0 0">
            Both columns become required below. Every teacher’s first password is the value in your
            password column — <strong>which makes this file a list of working logins</strong> until each
            person changes hers. Each account must be changed at first sign-in, and no password is stored
            anywhere you can read it back.
          </p>`
          : html`
          <p class="muted" style="margin:10px 0 0 0">
            No logins are created. Each teacher registers on her own tablet and claims the profile imported
            for her, choosing her own username and password. Nothing has to be distributed.
          </p>
          <div style="margin:10px 0 0 0">
            <label style="display:block">
              <input type="radio" name="trust" .checked="${this.trustState === 'trusted'}"
                @change="${() => this.setTrustState('trusted')}">
              Trust now: she reaches her data as soon as she signs in
            </label>
            <label style="display:block">
              <input type="radio" name="trust" .checked="${this.trustState === 'unconfirmed'}"
                @change="${() => this.setTrustState('unconfirmed')}">
              Confirm later: she reaches nothing until an administrator confirms her
            </label>
          </div>
          ${this.claimFieldConfigured ? html`
            <p class="muted" style="margin:6px 0 0 0">
              She proves who she is with her <span class="mono">${this.claimField}</span>, which this
              import writes onto her profile. Make sure that column is mapped.
            </p>`
            : html`
            <div class="note note--warn" style="margin:10px 0 0 0">
              <strong>This group has no claim field configured</strong>, so there is nothing for a teacher
              to type to find her profile — she will create a second one instead, and the import will not
              recognise her. Set <span class="mono">registrationClaimField</span> on the group before
              relying on this, or tick the box above.
            </div>`}`}
        <div style="margin:14px 0 0 0">
          <strong>Sync</strong>
          <label style="display:block;margin-top:4px">
            <input type="radio" name="sync" .checked="${this.syncMode === 'default'}"
              @change="${() => this.setSyncMode('default')}">
            Group default
            <span class="muted" style="display:block;margin-left:22px">Uses the group's sync setting. Nothing changes for people already imported.</span>
          </label>
          <label style="display:block;margin-top:4px">
            <input type="radio" name="sync" .checked="${this.syncMode === 'assignment'}"
              @change="${() => this.setSyncMode('assignment')}">
            By assignment
            <span class="muted" style="display:block;margin-left:22px">Records of whatever this person is assigned to on the Assignments tab. A school on this person records where they work; it does not download that school's data.</span>
          </label>
          <label style="display:block;margin-top:4px">
            <input type="radio" name="sync" .checked="${this.syncMode === 'location'}"
              @change="${() => this.setSyncMode('location')}">
            By location
            <span class="muted" style="display:block;margin-left:22px">For coaches and supervisors: downloads all records at every school listed for this person, for forms set to download by location, plus what they are assigned to.</span>
          </label>
          <label style="display:block;margin-top:10px">
            <input type="checkbox" .checked="${this.addLocations}"
              @change="${e => this.setAddLocations(e.target.checked)}">
            Add locations to user
            <span class="muted" style="display:block;margin-left:22px">Checked: each row adds its school to the person's current schools, and none are removed. Use one row per school. Unchecked: the schools in this file replace the schools of every person on the list.</span>
          </label>
        </div>
      </div>
    `
  }

  renderUpload () {
    return html`
      <div class="card">
        <div class="card__title"><h2>Teachers</h2><span class="muted">CSV or XLSX</span></div>
        <p>
          Import teacher identities. Each row becomes a user profile she can edit, placed at her school and
          trusted to sync — never owned by the import the way a student record is.
        </p>
        ${this.blockingReason && (!this.templateReady || !this.serviceAccountReady) ? html`
          <div class="note note--warn"><strong>${this.blockingReason}</strong></div>` : ''}
        ${this.renderMode()}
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
    return html`
      <div class="card">
        <div class="card__title">
          <h2>Map columns</h2>
          <span class="muted">${this.rows.length} rows from ${this.fileName}</span>
        </div>

        ${this.sheets.length > 1 ? html`
          <div class="row" style="margin-bottom:14px">
            <label for="sheet">Sheet</label>
            <select id="sheet" @change="${event => this.selectSheet(event.target.value)}">
              ${this.sheets.map(name => html`
                <option value="${name}" ?selected="${name === this.sheet}">${name}</option>`)}
            </select>
          </div>` : ''}

        ${this.renderMode()}

        <p class="muted">
          These are the fields <strong>this group’s user-profile form</strong> declares, read from the
          stored template, plus the structural ones. A field the form does not collect is not offered.
        </p>

        <div class="map-grid">
          ${this.fields.map(field => this.renderField(field))}
        </div>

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

  renderField (field) {
    const isFixed = this.fixed[field.key] !== undefined
    return html`
      <label for="f-${field.key}">
        ${field.label}${field.required ? html` <span style="color:var(--tc-red-orange)">*</span>` : ''}
        ${field.hint ? html`<div class="hint">${field.hint}</div>` : ''}
      </label>
      <div>
        <select id="f-${field.key}" @change="${event => this.onFieldSource(field, event.target.value)}">
          <option value="">— not in this file —</option>
          ${this.headers.map(header => html`
            <option value="${header}" ?selected="${!isFixed && this.mapping[field.key] === header}">${header}</option>`)}
          ${field.key === 'username' || field.key === 'password' ? '' : html`
            <option value="__fixed__" ?selected="${isFixed}">— same value for every row —</option>`}
        </select>
        ${isFixed ? html`
          <input type="text" style="margin-top:6px;width:100%" .value="${this.fixed[field.key]}"
            placeholder="Value for all ${this.rows.length} rows"
            @input="${event => { this.fixed = { ...this.fixed, [field.key]: event.target.value } }}">` : ''}
        ${this.renderValueMap(field)}
      </div>
    `
  }

  /**
   * Translate this file's vocabulary into the form's, for a field the profile form renders as options (shared `lib/value-map.js`).
   */
  renderValueMap (field) {
    return renderValueMap({
      options: (this.optionsByInput || {})[field.key] || [],
      values: distinctValues(this.rows, {
        column: this.mapping[field.key],
        fixedValue: this.fixed[field.key]
      }),
      chosen: this.valueMaps[field.key] || {},
      onChange: (value, target) => {
        const forField = { ...(this.valueMaps[field.key] || {}), [value]: target }
        this.valueMaps = { ...this.valueMaps, [field.key]: forField }
        // A preview run against a different translation table is a preview of something else.
        this.report = null
        this.result = null
        this.acknowledged = false
        if (this.step === 'report') this.step = 'map'
      }
    })
  }

  onFieldSource (field, value) {
    const fixed = { ...this.fixed }
    if (value === '__fixed__') {
      // Deliberately unreachable for username and password: one value for every row would be one login
      // shared by everybody, or one password everybody knows.
      fixed[field.key] = fixed[field.key] || ''
      this.fixed = fixed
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
    const accounts = result.accounts || []
    return html`
      <div class="card">
        <div class="card__title">
          <h2>${this.applied ? 'Applied' : 'Preview'}</h2>
          <span class="muted">${this.rows.length} rows from ${this.fileName}</span>
        </div>

        ${this.applied ? html`
          <div class="note">
            <strong>Written.</strong> ${result.written} profile(s), run
            <span class="mono">${result.importRunId}</span>.
          </div>
          ${result.accessUpdate ? html`<roster-access-update-note .accessUpdate="${result.accessUpdate}"></roster-access-update-note>` : ''}`
          : html`<div class="note">Nothing has been written yet. This is what would happen.</div>`}

        ${result.credentialNote ? html`
          <div class="note ${this.createAccounts ? 'note--warn' : ''}">${result.credentialNote}</div>` : ''}
        ${result.trustNote ? html`<p class="muted">${result.trustNote}</p>` : ''}

        <div class="counts">
          ${this.count('created', report.created, 'new')}
          ${this.count('updated', report.updated, 'changed')}
          ${this.count('unchanged', report.unchanged, 'already correct')}
          ${this.count('error', (report.errors || []).length, 'errors')}
          ${this.count('unchanged', (report.warnings || []).length, 'warnings')}
        </div>

        ${this.renderIssued()}
        ${accounts.length > 0 ? this.renderAccounts(accounts) : ''}
        ${this.renderProblems('Errors', report.errors, 'error')}
        ${this.renderProblems('Needs an explicit decision', report.unsafe, 'unsafe')}
        ${this.renderProblems('Warnings', report.warnings, 'warning')}

        ${!this.applied && this.createAccounts && !this.hasErrors ? html`
          <div class="note note--warn" style="margin-top:16px">
            <label>
              <input type="checkbox" .checked="${this.acknowledged}"
                @change="${event => { this.acknowledged = event.target.checked }}">
              I have read the usernames above and they are the right people.
            </label>
          </div>` : ''}

        <div class="row" style="margin-top:24px">
          <button class="secondary" @click="${() => { this.step = 'map' }}">Back to mapping</button>
          ${(report.errors || []).length + (report.unsafe || []).length + (report.warnings || []).length > 0 ? html`
            <button class="secondary" @click="${() => this.downloadProblems()}">Download problem rows</button>` : ''}
          <span class="grow"></span>
          ${this.applied ? html`
            <button class="primary" @click="${() => this.reset()}">Import another file</button>` : html`
            <button class="primary"
              ?disabled="${this.hasErrors || this.hasUnsafe || this.busy || (this.createAccounts && !this.acknowledged)}"
              @click="${() => this.send({ dryRun: false })}">
              ${this.busy ? 'Applying…' : this.createAccounts ? 'Apply — create these logins' : 'Apply — write these profiles'}
            </button>`}
        </div>
      </div>
    `
  }

  /**
   * The one and only readable copy of each first password.
   *
   * Rendered before everything else on an apply, and never re-fetchable: the server keeps a bcrypt hash
   * and nothing else, so a lost password is an admin reset, not a lookup.
   */
  renderIssued () {
    const issued = (this.result || {}).issuedCredentials || []
    if (!this.applied || issued.length === 0) return ''
    return html`
      <div class="creds" style="margin:16px 0">
        <strong>${issued.length} first password(s) — shown once.</strong>
        <p class="muted" style="margin:6px 0 10px 0">
          These are not stored anywhere you can read them back. Take them now; a lost one is an
          administrator reset, not a lookup.
        </p>
        <div class="scroll-x">
          <table>
            <thead><tr><th>SIS id</th><th>Username</th><th>First password</th></tr></thead>
            <tbody>
              ${issued.map(credential => html`
                <tr>
                  <td class="mono">${credential.sourcedId}</td>
                  <td class="mono">${credential.username}</td>
                  <td class="mono">${credential.password}</td>
                </tr>`)}
            </tbody>
          </table>
        </div>
        <div class="row" style="margin-top:10px">
          <button class="secondary" @click="${() => this.downloadCredentials()}">Download as CSV</button>
        </div>
      </div>
    `
  }

  /**
   * The Profile column text for one account row.
   * @param {object} account - `{profileId}`; `profileId` is null on a dry run for a profile not created yet.
   * @returns {string} the profile id, or "New"
   */
  profileText (account) {
    return account.profileId || 'New'
  }

  /**
   * Every login this run touches, named.
   *
   * THE POINT OF THE PREVIEW. A count of 300 created looks identical whether the usernames are right or
   * unusable, and these names are read out to real people.
   */
  renderAccounts (accounts) {
    const label = {
      created: this.createAccounts ? 'new login' : 'new profile',
      exists: 'already has a login',
      'self-registers': 'registers herself'
    }
    return html`
      <h3>${this.createAccounts ? 'Logins' : 'Profiles'} <span class="badge">${accounts.length}</span></h3>
      <div class="scroll-x">
        <table>
          <thead>
            <tr><th>SIS id</th>${this.createAccounts ? html`<th>Username</th>` : ''}<th>Profile</th><th></th></tr>
          </thead>
          <tbody>
            ${accounts.map(account => html`
              <tr>
                <td class="mono">${account.sourcedId}</td>
                ${this.createAccounts ? html`<td class="mono">${account.username}</td>` : ''}
                <td class="mono muted">${this.profileText(account)}</td>
                <td><span class="badge">${label[account.action] || account.action}</span></td>
              </tr>`)}
          </tbody>
        </table>
      </div>
    `
  }

  renderProblems (title, problems, kind) {
    const list = problems || []
    if (list.length === 0) return ''
    return html`
      <h3>${title} <span class="badge badge--${kind}">${list.length}</span></h3>
      <div class="scroll-x">
        <table>
          <thead><tr><th>Line</th><th>Code</th><th>Field</th><th>Value</th><th>What it means</th></tr></thead>
          <tbody>
            ${list.map(problem => html`
              <tr>
                <td class="mono">${problem.sourceLine !== undefined ? problem.sourceLine : '—'}</td>
                <td class="mono">${problem.code}</td>
                <td class="mono">${problem.field || ''}</td>
                <td class="mono">${problem.value === undefined ? '' : problem.value}</td>
                <td>${problem.message}</td>
              </tr>`)}
          </tbody>
        </table>
      </div>
    `
  }

  count (kind, value, label) {
    return html`
      <div class="count count--${kind}">
        <span class="count__value">${value === undefined ? 0 : value}</span>
        <span class="count__label">${label}</span>
      </div>`
  }
}

window.customElements.define('roster-teachers-tab', TeachersTab)
