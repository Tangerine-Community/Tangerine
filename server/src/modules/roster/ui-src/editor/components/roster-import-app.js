import './schools-tab.js'
import './templates-tab.js'
import './students-tab.js'
import './teachers-tab.js'
import './classes-tab.js'
import './courses-tab.js'
import { LitElement, html, css } from 'lit-element'
import { sharedStyles } from './shared-styles.js'
import { status, installGuard, installServiceAccount, getTemplates, currentGroupId } from '../lib/api.js'

/**
 * Shell for the roster import: declares the tabs, disabling those not yet ready.
 */
const TABS = [
  { id: 'schools', label: 'Schools', ready: true },
  { id: 'templates', label: 'Templates', ready: true },
  { id: 'students', label: 'Students', ready: true },
  { id: 'teachers', label: 'Teachers', ready: true },
  // Renamed 2026-11-09 (owner): the tab assigns people -- teachers and coaches -- to classes. Id unchanged.
  { id: 'classes', label: 'Assignments', ready: true },
  // The read-only listing (browse the imported grades/subjects/classes + export) sits last, after the
  // import tabs that produce the data it shows.
  { id: 'courses', label: 'Grades & subjects', ready: true }
]

class RosterImportApp extends LitElement {
  static get properties () {
    return {
      tab: { type: String },
      moduleStatus: { type: Object },
      moduleError: { type: String },
      guardOutcome: { type: String },
      serviceAccountOutcome: { type: String },
      templates: { type: Object },
      checking: { type: Boolean }
    }
  }

  static get styles () {
    return [sharedStyles, css`
      header { margin-bottom: 22px; }
      .brand { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
      .brand__mark { width: 10px; height: 26px; background: var(--tc-orange); border-radius: 2px; }
      footer { margin-top: 30px; font-size: 11px; color: var(--tc-gray-dark); }
      .stub { text-align: center; padding: 40px 20px; }
    `]
  }

  constructor () {
    super()
    this.tab = 'schools'
    this.moduleStatus = null
    this.moduleError = ''
    this.guardOutcome = ''
    this.serviceAccountOutcome = ''
    this.templates = null
    this.checking = true
  }

  async connectedCallback () {
    super.connectedCallback()
    try {
      const result = await status()
      this.moduleStatus = result && result.ok ? result : null
      if (!this.moduleStatus) {
        this.moduleError = 'The roster module answered, but not as expected.'
      }
    } catch (error) {
      this.moduleError = error.message
    } finally {
      this.checking = false
    }
    // Read here rather than in the Students tab, so that tab can say WHY it is blocked before the operator
    // has picked a file -- and re-read whenever the Templates tab stores one.
    this.addEventListener('roster-templates-changed', () => this.readTemplates())
    await this.readTemplates()
  }

  async readTemplates () {
    try {
      const stored = await getTemplates()
      this.templates = (stored && stored.templates) || {}
    } catch (error) {
      this.templates = null
    }
  }

  async onInstallServiceAccount () {
    this.serviceAccountOutcome = 'working'
    try {
      const result = await installServiceAccount()
      this.serviceAccountOutcome = result && result.ok ? (result.outcome || 'installed') : 'failed'
      if (result && result.ok) {
        // Re-read rather than patching the flag locally: the point of the banner is to report what the
        // server holds, not what this page believes it just did.
        const refreshed = await status()
        if (refreshed && refreshed.ok) this.moduleStatus = refreshed
      }
    } catch (error) {
      this.serviceAccountOutcome = `failed: ${error.message}`
    }
  }

  async onInstallGuard () {
    this.guardOutcome = 'working'
    try {
      const result = await installGuard()
      this.guardOutcome = result && result.ok ? result.outcome : 'failed'
    } catch (error) {
      this.guardOutcome = `failed: ${error.message}`
    }
  }

  render () {
    return html`
      <header>
        <div class="brand">
          <span class="brand__mark"></span>
          <h1>Roster import</h1>
          <span class="muted">${currentGroupId() || 'no group in the URL'}</span>
        </div>
        <p>
          Load schools, students, teachers and teaching assignments from a file. Every import previews
          first and writes nothing until you say so.
        </p>
      </header>

      ${this.renderModuleState()}

      <div class="tabs" role="tablist">
        ${TABS.map(tab => html`
          <button class="tab" role="tab"
            aria-selected="${this.tab === tab.id}"
            ?disabled="${!tab.ready}"
            title="${tab.ready ? '' : `Not built yet — ${tab.phase}`}"
            @click="${() => { if (tab.ready) this.tab = tab.id }}">
            ${tab.label}
          </button>`)}
      </div>

      ${this.moduleStatus ? this.renderTab() : ''}

      <footer>
        Tangerine® is a registered trademark of Research Triangle Institute, used under exclusive
        license. © 2026 Tangerine Central, LLC. All rights reserved.
      </footer>
    `
  }

  renderModuleState () {
    if (this.checking) return html`<p class="muted">Checking the roster module…</p>`

    if (!this.moduleStatus) {
      return html`
        <div class="note note--warn">
          <strong>The roster module is not answering.</strong>
          <p style="margin:6px 0 0 0">${this.moduleError}</p>
          <p style="margin:6px 0 0 0">
            Enable it on the server with <span class="mono">enable-module roster</span> and restart, then
            reload this page.
          </p>
        </div>`
    }

    return html`
      <div class="note">
        <div class="row">
          <span class="grow">
            Module reachable · row schema <span class="mono">${this.moduleStatus.rosterSchemaVersion}</span>
            · up to <span class="mono">${this.moduleStatus.maxRows}</span> rows per batch
          </span>
          <button class="secondary" @click="${() => this.onInstallGuard()}"
            title="Installs the server-side rule that stops devices overwriting imported identity records.">
            ${this.guardOutcome === 'working' ? 'Installing…' : 'Check write guard'}
          </button>
        </div>
        <p style="margin:8px 0 0 0">
          ${(this.moduleStatus.levels || []).length > 0 ? html`
            Location levels in this group:
            <span class="mono">${(this.moduleStatus.levels || []).join(' › ')}</span>` : html`
            <strong>This group's location list has no levels.</strong> Add them in
            Configure → Location Lists first.`}
        </p>
        <p style="margin:8px 0 0 0">
          ${this.moduleStatus.serviceAccountInstalled ? html`
            Imports are attributed to <span class="mono">${this.moduleStatus.serviceAccountId}</span>.`
            : html`
            <strong>No import service account.</strong> Every imported record has to be attributable to a
            real profile, so the student import refuses to run until this exists.
            <button class="secondary" @click="${() => this.onInstallServiceAccount()}">
              ${this.serviceAccountOutcome === 'working' ? 'Installing…' : 'Install it'}
            </button>`}
        </p>
        ${this.guardOutcome && this.guardOutcome !== 'working' ? html`
          <p style="margin:8px 0 0 0">Write guard: <span class="mono">${this.guardOutcome}</span></p>` : ''}
        ${this.serviceAccountOutcome && this.serviceAccountOutcome !== 'working' ? html`
          <p style="margin:8px 0 0 0">Service account: <span class="mono">${this.serviceAccountOutcome}</span></p>` : ''}
      </div>
    `
  }

  renderTab () {
    // The levels come from the group's own location list, never from a constant in here.
    if (this.tab === 'schools') {
      return html`<roster-schools-tab .levels="${this.moduleStatus.levels || []}"></roster-schools-tab>`
    }
    if (this.tab === 'templates') {
      return html`<roster-templates-tab></roster-templates-tab>`
    }
    if (this.tab === 'students') {
      const template = (this.templates || {})['student-registration']
      // The annex's inputs are offered on the SAME screen. The split is about which document a value is
      // written to, and the operator maps one file of children, not two record shapes.
      const annex = (this.templates || {})['student-annex']
      return html`<roster-students-tab
        .inputNames="${(template && template.inputNames) || []}"
        .annexInputNames="${(annex && annex.inputNames) || []}"
        .optionsByInput="${Object.assign({}, (annex && annex.optionsByInput) || {},
          (template && template.optionsByInput) || {})}"
        .annexTemplateReady="${!!annex}"
        .templateReady="${!!template}"
        .serviceAccountReady="${!!this.moduleStatus.serviceAccountInstalled}"></roster-students-tab>`
    }
    if (this.tab === 'teachers') {
      const template = (this.templates || {})['user-profile']
      const claimField = this.moduleStatus.registrationClaimField || ''
      return html`<roster-teachers-tab
        .inputNames="${(template && template.inputNames) || []}"
        .optionsByInput="${(template && template.optionsByInput) || {}}"
        .templateReady="${!!template}"
        .claimField="${claimField}"
        .claimFieldConfigured="${!!claimField}"
        .serviceAccountReady="${!!this.moduleStatus.serviceAccountInstalled}"></roster-teachers-tab>`
    }
    if (this.tab === 'classes') {
      // No props: the tab reads the curriculum list itself, because that list is the authority on what a
      // class assesses and passing a copy through here would be a second, staler source of it.
      return html`<roster-classes-tab></roster-classes-tab>`
    }
    if (this.tab === 'courses') {
      // Read-only browse + OneRoster export; the tab reads the catalog and assignment tree itself.
      return html`<roster-courses-tab></roster-courses-tab>`
    }
    const tab = TABS.find(candidate => candidate.id === this.tab)
    return html`
      <div class="card stub">
        <h2>${tab ? tab.label : 'Not built'}</h2>
        <p>Arriving in ${tab && tab.phase ? tab.phase : 'a later phase'}.</p>
      </div>`
  }
}

window.customElements.define('roster-import-app', RosterImportApp)
