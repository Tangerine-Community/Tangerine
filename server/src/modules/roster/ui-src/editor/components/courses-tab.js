import { LitElement, html, css } from 'lit-element'
import { sharedStyles } from './shared-styles.js'
import { getCatalog, getAssignments, exportUrl } from '../lib/api.js'

/**
 * The Grades & subjects tab: a read-only, non-geographic roster view (picker from GET /catalog) with OneRoster CSV export.
 * It fetches the whole assignment tree once and filters in the browser; at ministry scale add a server-side filter to /assignments.
 */
const DIMENSIONS = [
  { key: 'year', label: 'Year', field: 'year' },
  { key: 'grade', label: 'Grade', field: 'grade' },
  { key: 'subject', label: 'Subject', field: 'curriculum' },
  { key: 'section', label: 'Section', field: 'stream' }
]

class CoursesTab extends LitElement {
  static get properties () {
    return {
      catalog: { type: Object },
      tree: { type: Object },
      selected: { type: Object },   // {key, value, label} or null
      view: { type: String },       // 'classes' | 'teachers' | 'students'
      page: { type: Number },       // 0-based page of the listing below
      loading: { type: Boolean },
      error: { type: String }
    }
  }

  static get PAGE_SIZE () { return 50 }

  static get styles () {
    return [sharedStyles, css`
      .dims { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
      .dim h3 { margin: 0 0 6px; font-size: 13px; color: var(--tc-gray-dark); font-weight: 600; }
      .chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .chip { font-size: 12px; padding: 4px 9px; border: 1px solid var(--tc-gray-light); border-radius: 12px; background: transparent; color: inherit; cursor: pointer; }
      .chip[aria-pressed="true"] { border-color: var(--tc-orange); background: #FEF1E7; color: #8A3D00; }
      .chip .count { opacity: 0.6; margin-left: 4px; }
      .toolbar { display: flex; align-items: center; gap: 8px; margin: 18px 0 10px; flex-wrap: wrap; }
      .toolbar .grow { flex: 1; }
      .seg button { font-size: 12px; padding: 5px 11px; border: 1px solid var(--tc-gray-light); background: transparent; color: inherit; cursor: pointer; }
      .seg button:first-child { border-radius: 5px 0 0 5px; }
      .seg button:last-child { border-radius: 0 5px 5px 0; border-left: 0; }
      .seg button[aria-pressed="true"] { background: var(--tc-orange); color: #fff; border-color: var(--tc-orange); }
      table { width: 100%; border-collapse: collapse; font-size: 13px; }
      th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--tc-gray-light); vertical-align: top; }
      th { font-size: 12px; color: var(--tc-gray-dark); }
      .muted { color: var(--tc-gray-dark); }
      a.export { text-decoration: none; display: inline-block; font-size: 13px; padding: 6px 14px; border-radius: 5px; background: var(--tc-orange); color: var(--tc-white); }
      a.export:hover { background: var(--tc-orange-light); }
      .pager { display: flex; align-items: center; gap: 12px; margin-top: 10px; font-size: 12px; }
      .pager button { font-size: 12px; padding: 4px 10px; border: 1px solid var(--tc-gray-light); background: transparent; color: inherit; cursor: pointer; border-radius: 5px; }
      .pager button[disabled] { opacity: 0.4; cursor: default; }
      @media (prefers-color-scheme: dark) {
        .chip[aria-pressed="true"] { background: #35210F; color: #F6B27A; }
      }
    `]
  }

  constructor () {
    super()
    this.catalog = null
    this.tree = null
    this.selected = null
    this.view = 'classes'
    this.page = 0
    this.loading = false
    this.error = ''
  }

  /** One page of rows, plus a Previous/Next control. Any change of filter/view resets to page 0. */
  paged (rows) {
    const size = CoursesTab.PAGE_SIZE
    const start = this.page * size
    return rows.slice(start, start + size)
  }

  pager (total) {
    const size = CoursesTab.PAGE_SIZE
    const pages = Math.max(1, Math.ceil(total / size))
    if (pages <= 1) return html``
    const from = this.page * size + 1
    const to = Math.min(total, (this.page + 1) * size)
    return html`
      <div class="pager">
        <button ?disabled="${this.page === 0}" @click="${() => { this.page = this.page - 1 }}">Previous</button>
        <span class="muted">${from}–${to} of ${total} · page ${this.page + 1} / ${pages}</span>
        <button ?disabled="${this.page >= pages - 1}" @click="${() => { this.page = this.page + 1 }}">Next</button>
      </div>`
  }

  connectedCallback () {
    super.connectedCallback()
    this.load()
  }

  async load () {
    this.loading = true
    this.error = ''
    try {
      const [catalog, tree] = await Promise.all([getCatalog(), getAssignments({ students: true })])
      this.catalog = catalog
      this.tree = tree
    } catch (error) {
      this.error = error.message
    } finally {
      this.loading = false
    }
  }

  select (key, value, label, display) {
    this.selected = this.selected && this.selected.key === key && this.selected.value === value
      ? null
      : { key, value, label, display: display || value }
    this.page = 0
  }

  setView (v) { this.view = v; this.page = 0 }

  /** Every class in the tree, flattened with its school label attached. */
  allClasses () {
    if (!this.tree) return []
    return (this.tree.schools || []).flatMap(school =>
      (school.classes || []).map(klass => ({ ...klass, schoolLabel: school.label })))
  }

  /** The classes matching the current selection (all of them when nothing is selected). */
  filteredClasses () {
    const classes = this.allClasses()
    if (!this.selected) return classes
    const { key, value } = this.selected
    const field = DIMENSIONS.find(d => d.key === key).field
    return classes.filter(klass => {
      const v = klass[field]
      return Array.isArray(v) ? v.includes(value) : String(v == null ? '' : v) === value
    })
  }

  render () {
    if (this.loading) return html`<div class="card"><p class="muted">Loading…</p></div>`
    if (this.error) return html`<div class="card"><div class="note note--warn"><strong>${this.error}</strong></div></div>`
    if (!this.catalog) return html``

    return html`
      <div class="card">
        <div class="card__title"><h2>Grades &amp; subjects</h2><span class="muted">read-only</span></div>
        <p>Pick a Year, Grade, Subject or Section to filter the roster below, then export it as OneRoster
          CSV. Nothing here writes.</p>
        <div class="dims">
          ${DIMENSIONS.map(dim => this.renderDim(dim))}
        </div>
      </div>
      ${this.renderView()}
    `
  }

  renderDim (dim) {
    const values = this.catalog[dim.key + 's'] || this.catalog[dim.key] || []
    return html`
      <div class="dim">
        <h3>${dim.label}</h3>
        <div class="chips">
          ${values.length === 0 ? html`<span class="muted" style="font-size:12px">none</span>` : ''}
          ${values.map(entry => html`
            <button class="chip"
              aria-pressed="${this.selected && this.selected.key === dim.key && this.selected.value === entry.value}"
              @click="${() => this.select(dim.key, entry.value, dim.label, entry.label || entry.value)}">
              ${entry.label || entry.value}<span class="count">${entry.count}</span>
            </button>`)}
        </div>
      </div>`
  }

  renderView () {
    const classes = this.filteredClasses()
    const filter = this.selected ? { [this.selected.key]: this.selected.value } : {}
    return html`
      <div class="card">
        <div class="toolbar">
          <div class="seg">
            ${['classes', 'teachers', 'students'].map(v => html`
              <button aria-pressed="${this.view === v}" @click="${() => this.setView(v)}">
                ${v[0].toUpperCase() + v.slice(1)}
              </button>`)}
          </div>
          <span class="grow"></span>
          <span class="muted" style="font-size:12px">
            ${this.selected ? html`${this.selected.label}: <strong>${this.selected.display}</strong>` : 'whole group'}
          </span>
          <a class="button export" href="${exportUrl(filter)}"
            title="Download OneRoster CSV bulk (schools, teachers, students, classes)">Export CSV</a>
        </div>
        ${this.view === 'classes' ? this.renderClasses(classes) : ''}
        ${this.view === 'teachers' ? this.renderTeachers(classes) : ''}
        ${this.view === 'students' ? this.renderStudents(classes) : ''}
      </div>`
  }

  renderClasses (classes) {
    if (classes.length === 0) return html`<p class="muted">No classes for this selection.</p>`
    return html`
      <table>
        <thead><tr><th>Class</th><th>School</th><th>Grade</th><th>Section</th><th>Teachers</th><th>Students</th></tr></thead>
        <tbody>
          ${this.paged(classes).map(klass => html`
            <tr>
              <td>${klass.className || klass.classKey}</td>
              <td>${klass.schoolLabel}</td>
              <td>${klass.grade || ''}</td>
              <td>${klass.stream || ''}</td>
              <td>${(klass.teachers || []).map(t => t.name || t.profileId).join(', ') || html`<span class="muted">—</span>`}</td>
              <td>${klass.children}</td>
            </tr>`)}
        </tbody>
      </table>
      ${this.pager(classes.length)}`
  }

  renderTeachers (classes) {
    // Distinct teachers across the filtered classes, each with the classes they teach.
    const byId = new Map()
    for (const klass of classes) {
      for (const t of (klass.teachers || [])) {
        if (!byId.has(t.profileId)) byId.set(t.profileId, { name: t.name || t.profileId, classes: [] })
        byId.get(t.profileId).classes.push(klass.className || klass.classKey)
      }
    }
    const teachers = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
    if (teachers.length === 0) return html`<p class="muted">No teachers for this selection.</p>`
    return html`
      <table>
        <thead><tr><th>Teacher</th><th>Classes</th></tr></thead>
        <tbody>
          ${this.paged(teachers).map(t => html`<tr><td>${t.name}</td><td>${t.classes.join(', ')}</td></tr>`)}
        </tbody>
      </table>
      ${this.pager(teachers.length)}`
  }

  renderStudents (classes) {
    // Distinct students across the filtered classes (a child in two subjects appears once).
    const byId = new Map()
    for (const klass of classes) {
      for (const s of (klass.students || [])) {
        if (!byId.has(s.id)) byId.set(s.id, { name: s.name || '', sisId: s.sisId || '', classes: [] })
        byId.get(s.id).classes.push(klass.className || klass.classKey)
      }
    }
    const students = [...byId.values()].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    if (students.length === 0) return html`<p class="muted">No students for this selection.</p>`
    return html`
      <table>
        <thead><tr><th>Student</th><th>SIS id</th><th>Classes</th></tr></thead>
        <tbody>
          ${this.paged(students).map(s => html`
            <tr><td>${s.name || html`<span class="muted">—</span>`}</td><td>${s.sisId}</td><td>${s.classes.join(', ')}</td></tr>`)}
        </tbody>
      </table>
      ${this.pager(students.length)}`
  }
}

window.customElements.define('roster-courses-tab', CoursesTab)
