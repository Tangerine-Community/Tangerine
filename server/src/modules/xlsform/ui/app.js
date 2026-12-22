/**
 * The XLSForm interoperability editor screen: export listed forms, import workbooks as unlisted forms, with a dry-run check first.
 * Host contract (form-sharing/ui/app.js): logic lives in a custom element. Workbook text is untrusted: escape() everything except the dry-run formHtml.
 */
// IIFE: the top-level names here must never land on the editor shell globals.
(function () {

const { escape, groupIdFromUrl } = globalThis.TangerineModuleUi

// --- permissions ------------------------------------------------------------

// `can` is GET /permissions. It only hides buttons; the server refuses the action either way.
const mayExport = (can) => !!(can && can.importExport)
const mayImport = (can) => !!(can && can.importExport && can.manageForms)

function renderTabs (can) {
  const tabs = []
  if (mayExport(can)) tabs.push('<button class="btn quiet" data-tab="export">Export</button>')
  if (mayImport(can)) tabs.push('<button class="btn quiet" data-tab="import">Import</button>')
  return tabs.length ? tabs.join(' ') : '<p class="muted">You do not have permission to import or export forms.</p>'
}

// --- readiness --------------------------------------------------------------

// A check answers for exactly one selection: the forms picked, or the files and their choices.
const exportKey = (ids) => JSON.stringify([...ids].sort())
const importKey = (files, choices) => JSON.stringify([[...files].map(f => [f.name, f.size, f.lastModified]), choices])
const isReady = (checked, key) => !!checked && checked.key === key

function renderActions (kind, can, ready) {
  const off = ready ? '' : ' disabled'
  if (kind === 'export') {
    return mayExport(can) ? `<button class="btn quiet" data-check="export">Check</button> <button class="btn" data-download${off}>Download</button>` : ''
  }
  return mayImport(can) ? `<button class="btn quiet" data-check="import">Check</button> <button class="btn" data-import${off}>Import</button>` : ''
}

// --- reports ----------------------------------------------------------------

function renderReport (report) {
  const rows = report || []
  if (!rows.length) return '<p class="muted">Everything converts as it is.</p>'
  const counts = {}
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1
  const summary = Object.entries(counts).map(([s, n]) => `${n} ${escape(s)}`).join(' &middot; ')
  return `<p class="muted">${summary}</p><table class="grid"><thead><tr><th>Row</th><th>Name</th><th>What happened</th><th>Why</th></tr></thead><tbody>${
    rows.map(r => `<tr><td>${escape(r.row)}</td><td><code>${escape(r.name)}</code></td><td>${escape(r.status)}</td><td>${escape(r.reason)}</td></tr>`).join('')
  }</tbody></table>`
}

function renderFormList (forms, selected) {
  if (!(forms || []).length) return '<p class="muted">This group has no listed forms.</p>'
  return `<ul class="plain">${forms.map(f => `<li><label><input type="checkbox" data-form-id="${escape(f.id)}"${selected.includes(f.id) ? ' checked' : ''}>
    ${escape(f.title)} <code>${escape(f.id)}</code>${f.platform ? ' <span class="pill">platform form</span>' : ''}</label></li>`).join('')}</ul>`
}

function renderExportReport (result) {
  return ((result && result.forms) || []).map(f => `<section class="file">
    <h3>${escape(f.title)} <code>${escape(f.id)}</code></h3>${renderReport(f.report)}</section>`).join('')
}

// --- import -----------------------------------------------------------------

const list = (values) => (values || []).map(escape).join(', ')
// LANG_MODES hints carry pre-escaped entities; decode those two, then escape everything.
const hint = (text) => escape(String(text || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
const option = (value, label, selected) => `<option value="${escape(value)}"${selected ? ' selected' : ''}>${escape(label)}</option>`
const attrs = (i, choice, name, field) => `data-file="${i}" data-choice="${choice}"${name !== undefined ? ` data-name="${escape(name)}"` : ''}${field ? ` data-field="${escape(field)}"` : ''}`

function renderGrid (i, name, grid, fields) {
  return fields.map(field => field === 'autoStopMode'
    ? `<label>${escape(field)} <select ${attrs(i, 'grid', name, field)}>${option('', '-', !grid[field])}${['consecutive', 'first'].map(m => option(m, m, grid[field] === m)).join('')}</select></label>`
    : `<label>${escape(field)} <input type="number" min="0" step="1" value="${escape(grid[field])}" ${attrs(i, 'grid', name, field)}></label>`).join(' ')
}

function renderChoices (i, choices, options) {
  if (!options) return ''
  const c = choices || {}
  const langMode = c.langMode || 'tlang'
  const modes = options.langModes || []
  const current = modes.find(m => m.id === langMode)
  const language = langMode === 'single'
    ? ` <label>Language <select ${attrs(i, 'language')}>${option('', 'First in the workbook', !c.language)}${(options.languages || []).map(l => option(l, l, l === c.language)).join('')}</select></label>`
    : ''
  const overrides = c.overrides || {}
  const grids = c.grids || {}
  const rows = (options.rows || []).map(r => {
    const element = overrides[r.name] || r.element
    const choicesFor = [...new Set([r.element, ...(options.elements || [])])]
    return `<tr><td>${escape(r.row)}</td><td><code>${escape(r.name)}</code></td><td>${escape(r.type)}</td>
      <td><select ${attrs(i, 'override', r.name)}>${choicesFor.map(e => option(e, e, e === element)).join('')}</select></td>
      <td>${(options.gridElements || []).includes(element) ? renderGrid(i, r.name, grids[r.name] || {}, options.gridFields || []) : ''}</td></tr>`
  }).join('')
  return `<div class="choices">
    <label>Language mode <select ${attrs(i, 'langMode')}>${modes.map(m => option(m.id, m.label, m.id === langMode)).join('')}</select></label>${language}
    ${current ? `<div class="muted">${hint(current.hint)}</div>` : ''}
    ${rows ? `<details><summary>Elements and grids</summary><table class="grid"><thead><tr><th>Row</th><th>Name</th><th>XLSForm type</th><th>Element</th><th>Grid</th></tr></thead><tbody>${rows}</tbody></table></details>` : ''}
  </div>`
}

function renderSuggestions (i, suggestions, choices) {
  const consent = (choices && choices.consent) || []
  return (suggestions || []).map(s => `<div class="review-note">Row ${escape(s.row)} <code>${escape(s.name)}</code>: ${escape(s.reason)}
    ${s.suggest === 'tangy-consent'
      ? `<label><input type="checkbox" ${attrs(i, 'consent', s.name)}${consent.includes(s.name) ? ' checked' : ''}> make it a consent question</label>`
      : `<span class="muted">Try ${list(s.options)} under Elements and grids.</span>`}
    ${s.warning ? `<div class="flag">${escape(s.warning)}</div>` : ''}</div>`).join('')
}

// `options` / `suggestions` are the file's last good ones: a choice the server refuses keeps the
// controls, so the person can take it back.
function renderFileResult (r, i, choices, options, suggestions) {
  const head = `<h3>${escape(r.file)}</h3>`
  if (!r.ok) {
    return `<section class="file">${head}<div class="notice">${escape(r.message)}</div>
      ${renderSuggestions(i, suggestions, choices)}${renderChoices(i, choices, options)}</section>`
  }
  return `<section class="file">${head}
    <p><label>Title <input type="text" maxlength="200" ${attrs(i, 'title')} value="${escape((choices && choices.title) || r.formTitle || '')}"></label></p>
    <p>${escape(r.title)}: will be saved as <code>${escape(r.plannedId)}</code> (unlisted)${r.wantedId !== r.plannedId ? ` <span class="muted">(${escape(r.wantedId)} is taken)</span>` : ''}</p>
    ${(r.missingLanguages || []).length ? `<div class="notice">This group has no translation file for ${list(r.missingLanguages)}: those labels show blank on a tablet. Pick a plain-text language mode, or add the language to the group.</div>` : ''}
    ${(r.unknownElements || []).length ? `<div class="review-note">Uses elements this server does not define: ${list(r.unknownElements)}.</div>` : ''}
    ${renderSuggestions(i, r.suggestions, choices)}
    ${renderChoices(i, choices, r.options || options)}
    <h4>Report</h4>${renderReport(r.report)}
    <h4>Preview</h4><div class="preview" data-preview="${i}"></div>
  </section>`
}

function renderImportResults (result) {
  return ((result && result.results) || []).map(r => r.ok
    ? `<p class="saved">${escape(r.file)}: Saved as <code>${escape(r.writtenId)}</code>, unlisted. Open it in the form editor to review and list it.</p>`
    : `<div class="notice">${escape(r.file)}: ${escape(r.message)}</div>`).join('')
}

// A new choices array; the one given is never changed. Defaults are removed, so the server's
// strict schema only sees what the person chose.
function applyChoice (choices, i, { choice, name, field }, value, options) {
  const next = JSON.parse(JSON.stringify(choices))
  const c = next[i] = next[i] || {}
  const tidy = (key) => { if (!Object.keys(c[key]).length) delete c[key] }
  if (choice === 'langMode') {
    c.langMode = value
    if (value !== 'single') delete c.language
  }
  if (choice === 'title') {
    const title = String(value || '').trim()
    if (title) c.title = title
    else delete c.title
  }
  if (choice === 'language') {
    if (value) c.language = value
    else delete c.language
  }
  if (choice === 'consent') {
    const names = new Set(c.consent || [])
    if (value) names.add(name)
    else names.delete(name)
    c.consent = [...names]
    if (!c.consent.length) delete c.consent
  }
  if (choice === 'override') {
    const row = ((options && options.rows) || []).find(r => r.name === name)
    c.overrides = c.overrides || {}
    if (row && row.element === value) delete c.overrides[name]
    else c.overrides[name] = value
    tidy('overrides')
  }
  if (choice === 'grid') {
    c.grids = c.grids || {}
    const grid = c.grids[name] || {}
    if (value === '' || value === undefined) delete grid[field]
    else grid[field] = field === 'autoStopMode' ? value : Number(value)
    if (Object.keys(grid).length) c.grids[name] = grid
    else delete c.grids[name]
    tidy('grids')
  }
  return next
}

function errorText (status, body) {
  if (status === 403) return 'You do not have permission to do this.'
  // limitedUpload answers its limits in plain text.
  if (status === 413) return 'The upload is too large: too many files, or a file over the size limit.'
  let error
  try { error = JSON.parse(body) } catch (_) { /* not the API's JSON: {ok:false, code, message} */ }
  return error && error.message ? error.message : `Request failed (${status}).`
}

customElements.define('xlsform-app', class extends HTMLElement {

  connectedCallback () {
    // Both the shell route (/#/groups/<g>/modules/xlsform) and the direct UI route reach here.
    this.groupId = groupIdFromUrl(location.href)
    this.selected = []
    this.setFilesState([])
    this.innerHTML = `
      <nav data-slot="tabs">Loading…</nav>
      <section data-slot="export" hidden><h2>Export</h2>
        <p class="muted">Listed forms only. One form downloads as an .xlsx; several as a zip with a report.</p>
        <div data-slot="forms"></div><p data-slot="export-actions"></p><div data-slot="export-report"></div>
      </section>
      <section data-slot="import" hidden><h2>Import</h2>
        <p class="muted">Each workbook becomes a new form, unlisted: tablets do not see it until you list it.</p>
        <label class="drop" data-slot="drop">Drop .xlsx files here, or choose
          <input type="file" multiple accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
        <p data-slot="import-actions"></p><div data-slot="import-report"></div>
      </section>
      <p data-slot="message" role="status"></p>`
    this.addEventListener('click', (e) => this.onClick(e))
    this.addEventListener('change', (e) => this.onChange(e))
    const drop = this.slot('drop')
    drop.addEventListener('dragover', (e) => e.preventDefault())
    drop.addEventListener('drop', (e) => { e.preventDefault(); this.setFiles(e.dataTransfer.files) })
    this.run(async () => {
      this.can = await this.json('GET', '/permissions')
      this.slot('tabs').innerHTML = renderTabs(this.can)
      if (mayExport(this.can)) this.show('export')
    })
  }

  slot (name) { return this.querySelector(`[data-slot="${name}"]`) }
  say (text) { this.slot('message').textContent = text || '' }

  async request (method, path, body) {
    const response = await fetch(`/api/v1/${this.groupId}/xlsform${path}`, { method, credentials: 'same-origin', body })
    if (!response.ok) throw new Error(errorText(response.status, await response.text()))
    return response
  }
  async json (method, path, body) { return (await this.request(method, path, body)).json() }

  async run (fn) {
    this.say('')
    try { await fn() } catch (error) { this.say(error.message) }
  }

  show (tab) {
    for (const t of ['export', 'import']) this.slot(t).hidden = t !== tab
    if (tab === 'import') return this.renderImportActions()
    if (this.forms) return this.renderExportActions()
    return this.run(async () => {
      this.forms = await this.json('GET', '/forms')
      this.slot('forms').innerHTML = renderFormList(this.forms, this.selected)
      this.renderExportActions()
    })
  }

  // --- export ---

  renderExportActions () {
    this.slot('export-actions').innerHTML = renderActions('export', this.can, isReady(this.exportChecked, exportKey(this.selected)))
  }

  exportQuery () { return `formIds=${this.selected.map(encodeURIComponent).join(',')}` }

  checkExport () {
    if (!this.selected.length) return this.say('Pick at least one form.')
    const key = exportKey(this.selected)
    return this.run(async () => {
      const result = await this.json('GET', `/export?${this.exportQuery()}&dryRun=true`)
      if (key !== exportKey(this.selected)) return
      this.exportChecked = { key, ...result }
      this.slot('export-report').innerHTML = renderExportReport(result)
      this.renderExportActions()
    })
  }

  download () {
    if (!isReady(this.exportChecked, exportKey(this.selected))) return
    return this.run(async () => {
      const response = await this.request('GET', `/export?${this.exportQuery()}`)
      const name = ((response.headers.get('content-disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'xlsform-export'
      const url = URL.createObjectURL(await response.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
  }

  // --- import ---

  importKey () { return importKey(this.files, this.choices) }

  renderImportActions () {
    this.slot('import-actions').innerHTML = this.files.length ? renderActions('import', this.can, isReady(this.importChecked, this.importKey())) : ''
  }

  setFilesState (files) {
    this.files = files
    this.choices = files.map(() => ({}))
    this.lastGood = []
    this.importChecked = null
  }

  setFiles (fileList) {
    this.setFilesState([...(fileList || [])])
    this.slot('import-report').innerHTML = ''
    this.renderImportActions()
  }

  upload () {
    const body = new FormData()
    for (const f of this.files) body.append('files', f, f.name)
    body.append('choices', JSON.stringify(this.choices))
    return body
  }

  checkImport () {
    if (!this.files.length) return this.say('Choose at least one .xlsx file.')
    const key = this.importKey()
    const imports = this.imports || 0
    return this.run(async () => {
      const result = await this.json('POST', '/import?dryRun=true', this.upload())
      // A later choice already started a newer check: this one answers for nothing on screen.
      if (key !== this.importKey()) return
      // An import ran since this check started: answering now would re-enable Import, and a second
      // press would write a duplicate unlisted form.
      if (imports !== (this.imports || 0)) return
      this.importChecked = { key, ...result }
      result.results.forEach((r, i) => { if (r.ok) this.lastGood[i] = r })
      const report = this.slot('import-report')
      report.innerHTML = result.results.map((r, i) => {
        const last = this.lastGood[i] || {}
        return renderFileResult(r, i, this.choices[i], last.options, last.suggestions)
      }).join('')
      // The one value not escaped: the server-checked form, rendered live by the editor's elements.
      result.results.forEach((r, i) => {
        const box = report.querySelector(`[data-preview="${i}"]`)
        if (box && r.ok) box.innerHTML = r.formHtml
      })
      this.renderImportActions()
    })
  }

  doImport () {
    if (!isReady(this.importChecked, this.importKey())) return
    if (!confirm('Import these forms into this group? Each arrives unlisted, for review.')) return
    return this.run(async () => {
      this.imports = (this.imports || 0) + 1
      this.importChecked = null
      this.renderImportActions()
      const result = await this.json('POST', '/import', this.upload())
      this.slot('import-report').innerHTML = renderImportResults(result)
    })
  }

  // --- events ---

  onChange (e) {
    const t = e.target
    if (t.type === 'file') return this.setFiles(t.files)
    const d = t.dataset || {}
    if (d.formId !== undefined) {
      this.selected = t.checked ? [...new Set([...this.selected, d.formId])] : this.selected.filter(x => x !== d.formId)
      return this.renderExportActions()
    }
    if (d.choice) {
      const i = Number(d.file)
      const value = t.type === 'checkbox' ? t.checked : t.value
      this.choices = applyChoice(this.choices, i, { choice: d.choice, name: d.name, field: d.field }, value, (this.lastGood[i] || {}).options)
      this.renderImportActions()
      return this.checkImport()
    }
  }

  onClick (e) {
    const b = e.target.closest('button')
    if (!b || b.disabled) return
    const d = b.dataset
    if (d.tab) return this.show(d.tab)
    if (d.check === 'export') return this.checkExport()
    if (d.check === 'import') return this.checkImport()
    if (d.download !== undefined) return this.download()
    if (d.import !== undefined) return this.doImport()
  }

})

if (typeof module !== 'undefined') {
  module.exports = { escape, renderTabs, renderActions, renderReport, renderFormList, renderExportReport, renderFileResult, renderImportResults, applyChoice, exportKey, importKey, isReady, errorText }
}

})()
