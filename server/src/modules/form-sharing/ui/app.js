/**
 * The form-sharing editor screen: browse, preview (a print-out, never a render) and copy forms into this group.
 * Every provider value goes through escape(); nothing from another server is inserted as markup.
 */
// IIFE: the top-level names here must never land on the editor shell globals.
(function () {

// One copy for every module screen, loaded by index.html before this file (util/module-ui-helpers.js).
const { escape, groupIdFromUrl } = globalThis.TangerineModuleUi

const SHARE_ID = /^[A-Za-z0-9_-]{1,64}$/
const CONNECTION_ID = /^[A-Za-z0-9_-]{1,64}$/

const mb = (bytes) => `${Math.round(((bytes || 0) / (1024 * 1024)) * 10) / 10} MB`
const list = (values) => (values || []).map(escape).join(', ')
const reviewNote = (scripts) => {
  const n = (scripts || []).filter(s => s.level === 'review').length
  return n ? `<p class="flag">${n} script${n === 1 ? ' needs' : 's need'} review</p>` : '<p class="muted">No scripts need review</p>'
}
// Not a refusal: a group's custom app or content set can define elements this server does not know.
const unknownNote = (names) => ((names || []).length
  ? `<div class="review-note">Uses elements this server does not define: ${list(names)}. A custom app or content set may provide them; check they exist in this group before listing the form.</div>`
  : '')

const day = (iso) => escape(String(iso).slice(0, 10))
function access (c, now) {
  if (!c.hasSecret) return 'No key yet - enter the key from your library account'
  if (!c.keyExpiresAt) return 'key stored'
  const expired = Date.parse(c.keyExpiresAt) < now
  return `key stored &middot; ${expired ? `<span class="flag">expired ${day(c.keyExpiresAt)}</span>` : `expires ${day(c.keyExpiresAt)}`}`
}

// `can` is GET /permissions. It only hides buttons; the server refuses the action either way.
// The library is set in config.sh; a group holds one or more labelled keys for it.
function renderConnections (connections, can = {}, now = Date.now()) {
  return signUpNote(can.libraryUrl) + connectionRows(connections, can, now)
}

// Owner, 2026-11-12: link to the library and its free sign-up. Only a bare https origin becomes a link.
function signUpNote (base) {
  const origin = String(base || '').replace(/\/$/, '')
  if (!LIBRARY_ORIGIN.test(origin)) return ''
  const a = (href, text) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`
  return `<div class="fs-note"><mwc-icon aria-hidden="true">info</mwc-icon><p>Browse the ${a(`${origin}/`, 'central library')}. No account yet? ${a(`${origin}/sign-up`, 'Register for a free library account')}, then enter its key here.</p></div>`
}

function connectionRows (connections, can, now) {
  if (!connections.length) {
    return can.manage
      ? '<p>Enter the key from your library account to connect this group. <button class="btn" data-add-key>Add key</button></p>'
      : '<p class="muted">No library key yet. A manager of this group enters it.</p>'
  }
  const manage = (c) => can.manage
    ? `<button class="btn quiet" data-rekey="${c.id}">${c.hasSecret ? 'Replace key' : 'Enter key'}</button>
        <button class="btn quiet" data-remove="${c.id}">Remove</button>`
    : ''
  return `<table class="fs-table"><thead><tr><th>Name</th><th>Address</th><th>Access</th><th></th></tr></thead><tbody>${
    connections.map(c => `<tr class="fs-row">
      <td><div class="fs-title">${escape(c.label)}</div></td>
      <td><code>${escape(c.baseUrl)}</code></td>
      <td>${access(c, now)}</td>
      <td class="fs-actions">${CONNECTION_ID.test(c.id) ? `<button class="btn" data-connection="${c.id}">Browse</button>
        ${manage(c)}` : ''}</td>
    </tr>`).join('')
  }</tbody></table>${can.manage ? '<p><button class="btn quiet" data-add-key>Add another key</button></p>' : ''}`
}

// The library sends { id, url, attribution }; older releases sent a plain string.
const licence = (l) => escape(l && typeof l === 'object' ? l.id : l)

// View PDF is parked (owner, 2026-11-12): a form with PDFs links to its entry on the library site, which
// serves the site at / and the API at /api/* on the same address. Only a bare https origin becomes a link.
const LIBRARY_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i
function libraryLink (base, id, pdfs) {
  const origin = String(base || '').replace(/\/$/, '')
  if (!LIBRARY_ORIGIN.test(origin) || !(Array.isArray(pdfs) && pdfs.length)) return ''
  return `<a class="btn quiet" href="${origin}/instruments/${id}" target="_blank" rel="noopener noreferrer">View PDF in library</a>`
}

/** A label for a form whose library version is newer than the copy in this group. */
function newVersionNote (f) {
  return Number(f.version) > Number(f.copiedVersion)
    ? ` <span class="pill">New version</span><div class="fs-sub">This group has version ${escape(f.copiedVersion)}</div>`
    : ''
}

function renderForms (result, can = {}, libraryUrl) {
  const forms = (result && result.forms) || []
  if (!forms.length) return '<p class="muted">No forms match.</p>'
  // A table like the editor's Improved devices list: one row per form, tags as chips (escaped).
  const chips = (values) => (values || []).map(v => `<span class="chip">${escape(v)}</span>`).join('')
  const rows = forms.map(f => {
    const m = f.metadata || {}
    const id = SHARE_ID.test(f.shareId) ? f.shareId : null
    return `<tr class="fs-row">
      <td><div class="fs-title">${escape(f.title)}</div>${f.description ? `
        <div class="fs-sub">${escape(f.description)}</div>` : ''}</td>
      <td>${escape(f.version)}${newVersionNote(f)}</td>
      <td>${list(m.country)}</td>
      <td>${escape(m.year)}</td>
      <td>${list(m.language)}</td>
      <td class="fs-chips">${chips(m.tags)}</td>
      <td>${licence(f.licence)}${f.visibility === 'private' ? ' <span class="pill">private</span>' : ''}</td>
      <td class="fs-nowrap">${f.bundle ? mb(f.bundle.size) : ''}</td>
      <td class="fs-actions">${id ? `<button class="btn quiet" data-preview="${id}">Preview</button> ${libraryLink(libraryUrl, id, f.pdfs)}${can.copy ? ` <button class="btn" data-copy="${id}">Copy here</button>` : ''}` : '<span class="muted">invalid id</span>'}</td>
    </tr>`
  }).join('')
  const more = result.nextCursor ? `<div class="fs-more"><button class="btn quiet" data-cursor="${escape(result.nextCursor)}">More results</button></div>` : ''
  return `<div class="fs-table-wrap"><table class="fs-table"><thead><tr><th>Form</th><th>Version</th><th>Country</th><th>Year</th><th>Languages</th><th>Tags</th><th>Licence</th><th>Size</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>${more}`
}

function renderScripts (scripts) {
  if (!(scripts || []).length) return '<p class="muted">This form runs no scripts.</p>'
  return reviewNote(scripts) + scripts.map(s => `<div class="script ${s.level === 'review' ? 'review' : 'simple'}">
    <div><code>&lt;${escape(s.element)}&gt;</code> ${escape(s.id)} &middot; <code>${escape(s.attribute)}</code>
      ${s.level === 'review' ? `<span class="pill warn">review</span> <span class="muted">${list(s.reasons)}</span>` : '<span class="muted">helper calls and value checks only</span>'}</div>
    <pre>${escape(s.code)}</pre>
  </div>`).join('')
}

function renderPrintout (p, can = {}) {
  const m = p.metadata
  const checks = p.checks.copyable
    ? (SHARE_ID.test(m.shareId) && can.copy ? `<button class="btn" data-copy="${m.shareId}">Copy into this group</button> <span class="muted">It arrives unlisted, for review.</span>` : '')
    : `<div class="notice"><strong>Cannot be copied.</strong> ${escape(p.checks.message)}</div>`
  const inputs = (p.inputs || []).map(i => `<tr>
    <td>${escape(i.sectionId)}</td><td><code>${escape(i.name)}</code></td><td>${escape(i.element)}</td><td>${escape(i.label)}</td>
    <td>${escape(i.hintText)}</td><td>${escape(i.type)}</td>
    <td>${[i.required && 'required', i.disabled && 'disabled', i.hidden && 'hidden'].filter(Boolean).join(', ')}</td>
    <td>${(i.options || []).map(o => `${escape(o.value)} "${escape(o.label)}"`).join(', ')}</td>
  </tr>`).join('')
  return `<div class="printout">
    <p class="muted">${escape(m.description)}</p>
    ${p.size.warning ? `<div class="notice">${escape(p.size.warning)}</div>` : ''}
    <table class="kv">
      <tr><th>Share id</th><td><code>${escape(m.shareId)}</code></td></tr>
      <tr><th>Version</th><td>${escape(m.version)} &middot; published ${escape(m.publishedAt)}</td></tr>
      <tr><th>Licence</th><td>${licence(m.licence)} (${escape(m.visibility)})</td></tr>
      <tr><th>Signature</th><td>${m.signed ? 'Form files signed by the library' : '<span class="flag">Not signed</span> - checked by https and the connection key only'}</td></tr>
      <tr><th>Needs</th><td>${list((m.requires || {}).elements)}${(m.requires || {}).locationLevels ? `<div class="muted">location levels: ${list(m.requires.locationLevels)}</div>` : ''}</td></tr>
      <tr><th>Files</th><td>${(m.files || []).map(f => `<code>${escape(f.path)}</code> ${mb(f.size)}`).join('<br>')}<div class="muted">total ${mb(p.size.totalBytes)}</div></td></tr>
    </table>
    ${unknownNote(p.unknownElements)}
    ${checks}
    <h3>Sections</h3>
    <ol>${(p.sections || []).map(s => `<li><code>${escape(s.id)}</code> ${escape(s.title)}</li>`).join('')}</ol>
    <h3>Questions</h3>
    ${inputs ? `<table class="grid"><thead><tr><th>Section</th><th>Name</th><th>Type</th><th>Label</th><th>Hint</th><th>Data type</th><th>Flags</th><th>Options</th></tr></thead><tbody>${inputs}</tbody></table>` : '<p class="muted">No questions found.</p>'}
    <h3>Scripts</h3>
    ${renderScripts(p.scripts)}
  </div>`
}

function renderCopyResult (r) {
  return `<div class="printout">
    <h2>Copied as <code>${escape(r.formId)}</code></h2>
    <p>The form is in this group <strong>unlisted</strong>: tablets will not show it. Read the scripts below, then list it from
      <em>Forms</em> and release the app when you are ready.</p>
    ${r.signed ? '' : '<p class="flag">This release was not signed.</p>'}
    ${unknownNote(r.unknownElements)}
    <h3>Scripts</h3>
    ${renderScripts(r.scripts)}
  </div>`
}

// Owner, 2026-11-24: preview and copy result open in a pop-up (native <dialog>), not below the list.
// `title` is escaped here; `body` and `actions` are markup the renderers above already escaped.
function renderDialog (title, body, actions = '') {
  return `<header class="fs-dialog-header"><h2 class="fs-card-title" id="fs-dialog-title">${escape(title)}</h2>
      <button class="fs-dialog-x" type="button" data-close-dialog aria-label="Close">&times;</button></header>
    <div class="fs-dialog-body">${body}</div>
    <footer class="fs-dialog-footer"><button class="btn quiet" type="button" data-close-dialog>Close</button>${actions}</footer>`
}

// Copy moves to the footer; renderPrintout without `can` shows no inline Copy button.
// `source` is the label of the key the form was browsed with.
function renderPreviewDialog (p, can = {}, source) {
  const id = p.metadata.shareId
  const copy = p.checks.copyable && can.copy && SHARE_ID.test(id) ? ` <button class="btn" data-copy="${id}">Copy here</button>` : ''
  const from = source ? `<p class="muted">From: ${escape(source)}</p>` : ''
  return renderDialog(p.metadata.title, from + renderPrintout(p), copy)
}

const renderCopyDialog = (r) => renderDialog('Copied into this group', renderCopyResult(r))

// With a connection: a new key for it. Without: a new labelled key for this group.
function renderKeyForm (c) {
  const check = 'The library checks it before it is saved; if the library refuses it, nothing changes.'
  const buttons = '<button class="btn" type="submit">Save key</button> <button class="btn quiet" type="button" data-cancel-key>Cancel</button>'
  const secret = '<label>Key <input name="secret" type="password" autocomplete="new-password" required></label>'
  if (c) {
    return `<form data-form="key" data-connection-id="${CONNECTION_ID.test(c.id) ? c.id : ''}" autocomplete="off">
    <p>New key for <strong>${escape(c.label)}</strong>. ${check}</p>
    ${secret}
    ${buttons}
  </form>`
  }
  return `<form data-form="add-key" autocomplete="off">
    <p>A key from your library account, with a name to tell it apart (for example the workspace it opens). ${check}</p>
    <label>Name <input name="label" maxlength="60" required></label>
    ${secret}
    ${buttons}
  </form>`
}

function formsQuery (filters) {
  const pairs = []
  for (const key of ['country', 'year', 'tag', 'language', 'q', 'cursor']) {
    const values = key === 'tag' ? String(filters.tag || '').split(',') : [filters[key]]
    for (const v of values) if (v && String(v).trim()) pairs.push(`${key}=${encodeURIComponent(String(v).trim())}`)
  }
  return pairs.join('&')
}

function errorText (status, body) {
  let error
  try { error = JSON.parse(body) } catch (_) { /* not the API's JSON: {ok:false, code, message} */ }
  // KEY_REQUIRED is a 403 whose message says how to get a key; every other 403 is a permission.
  if (status === 403 && !(error && error.code === 'KEY_REQUIRED')) return 'You do not have permission to do this.'
  return error && error.message ? error.message : `Request failed (${status}).`
}

customElements.define('form-sharing-app', class extends HTMLElement {

  connectedCallback () {
    // Both the shell route (/#/groups/<g>/modules/form-sharing) and the direct UI route reach here.
    this.groupId = groupIdFromUrl(location.href)
    // Sections are cards with the blue header bar of the editor's Sync and Improved devices pages.
    this.innerHTML = `
      <section class="fs-card">
        <header class="fs-card-header"><mwc-icon aria-hidden="true">local_library</mwc-icon>
          <div><h2 class="fs-card-title">Library</h2><div class="fs-card-sub">Where this group copies forms from</div></div></header>
        <div class="fs-card-body"><div data-slot="connections">Loading…</div><div data-slot="rekey"></div></div>
      </section>
      <section class="fs-card" data-slot="browse" hidden>
        <header class="fs-card-header"><mwc-icon aria-hidden="true">search</mwc-icon>
          <div><h2 class="fs-card-title">Browse the library</h2><div class="fs-card-sub" data-slot="browsing"></div></div></header>
        <div class="fs-card-body">
          <form data-form="filters" class="fs-filters">
            <label class="fs-field fs-grow"><span>Search</span><input name="q" placeholder="Title or description"></label>
            <label class="fs-field"><span>Country</span><input name="country" placeholder="KE" size="6"></label>
            <label class="fs-field"><span>Year</span><input name="year" placeholder="2026" size="5"></label>
            <label class="fs-field"><span>Language</span><input name="language" placeholder="sw" size="6"></label>
            <label class="fs-field fs-grow"><span>Tags</span><input name="tag" placeholder="reading, grade 2"></label>
            <button class="btn" type="submit">Search</button>
          </form>
          <div data-slot="forms"></div>
        </div>
      </section>
      <dialog class="fs-dialog" aria-labelledby="fs-dialog-title"></dialog>
      <p data-slot="message" role="status"></p>`
    this.dialog = this.querySelector('dialog')
    this.addEventListener('click', (e) => this.onClick(e))
    this.addEventListener('submit', (e) => this.onSubmit(e))
    this.loadConnections()
  }

  slot (name) { return this.querySelector(`[data-slot="${name}"]`) }
  say (text) { this.slot('message').textContent = text || '' }

  async api (method, path, body) {
    const response = await fetch(`/api/v1/${this.groupId}/form-sharing${path}`, {
      method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined
    })
    const text = await response.text()
    if (!response.ok) throw new Error(errorText(response.status, text))
    return JSON.parse(text)
  }

  async run (fn) {
    this.say('')
    try { await fn() } catch (error) { this.say(error.message) }
  }

  // The status line sits behind the modal, so an error inside the pop-up is shown in the pop-up.
  async popup (title, wait, fn) {
    this.dialog.innerHTML = renderDialog(title, `<p class="muted">${wait}</p>`)
    if (!this.dialog.open) this.dialog.showModal()
    try { this.dialog.innerHTML = await fn() } catch (error) {
      this.dialog.innerHTML = renderDialog(title, `<p role="status">${escape(error.message)}</p>`)
    }
  }

  loadConnections () {
    return this.run(async () => {
      if (!this.can) this.can = await this.api('GET', '/permissions')
      this.connections = await this.api('GET', '/connections')
      this.slot('connections').innerHTML = renderConnections(this.connections, this.can)
    })
  }

  loadForms (cursor) {
    this.cursor = cursor
    return this.run(async () => {
      const filters = Object.fromEntries(new FormData(this.querySelector('[data-form="filters"]')))
      const query = formsQuery({ ...filters, cursor })
      const result = await this.api('GET', `/connections/${this.connectionId}/forms${query ? `?${query}` : ''}`)
      const c = (this.connections || []).find(x => x.id === this.connectionId)
      this.slot('forms').innerHTML = renderForms(result, this.can, c && c.baseUrl)
    })
  }

  onSubmit (e) {
    const form = e.target.closest('form')
    if (!form) return
    e.preventDefault()
    if (form.dataset.form === 'filters') return this.loadForms()
    const data = new FormData(form)
    const save = (fn) => this.run(async () => {
      await fn()
      this.slot('rekey').innerHTML = ''
      await this.loadConnections()
      this.say('Key saved.')
    })
    if (form.dataset.form === 'key') {
      const id = form.dataset.connectionId
      return save(() => this.api('PUT', `/connections/${id}/key`, { secret: data.get('secret') }))
    }
    if (form.dataset.form === 'add-key') return save(() => this.api('POST', '/connections', { label: data.get('label'), secret: data.get('secret') }))
  }

  showKeyForm (c) {
    this.slot('rekey').innerHTML = renderKeyForm(c)
    const input = this.slot('rekey').querySelector('input')
    if (input) input.focus()
  }

  onClick (e) {
    // A click on the backdrop lands on the <dialog> itself; Esc closes it natively.
    if (e.target === this.dialog) return this.dialog.close()
    const b = e.target.closest('button')
    if (!b) return
    const d = b.dataset
    if (d.connection) {
      this.connectionId = d.connection
      const c = (this.connections || []).find(x => x.id === d.connection)
      this.slot('browsing').textContent = c ? `From: ${c.label}` : ''
      this.slot('browse').hidden = false
      return this.loadForms()
    }
    if (d.cursor) return this.loadForms(d.cursor)
    if (d.rekey) {
      const c = (this.connections || []).find(x => x.id === d.rekey)
      if (c) this.showKeyForm(c)
      return
    }
    if (d.addKey !== undefined) return this.showKeyForm()
    if (d.remove) {
      const c = (this.connections || []).find(x => x.id === d.remove)
      if (!c || !confirm(`Remove the key "${c.label}"? Forms already copied stay in this group.`)) return
      return this.run(async () => {
        await this.api('DELETE', `/connections/${c.id}`)
        if (this.connectionId === c.id) { this.connectionId = null; this.slot('browse').hidden = true; this.slot('forms').innerHTML = '' }
        await this.loadConnections()
        this.say('Key removed.')
      })
    }
    if (d.cancelKey !== undefined) { this.slot('rekey').innerHTML = ''; return }
    if (d.closeDialog !== undefined) return this.dialog.close()
    if (d.preview) {
      const c = (this.connections || []).find(x => x.id === this.connectionId)
      return this.popup('Preview', 'Loading the print-out…', async () =>
        renderPreviewDialog(await this.api('GET', `/connections/${this.connectionId}/forms/${d.preview}/preview`), this.can, c && c.label))
    }
    if (d.copy && confirm('Copy this form into this group? It arrives unlisted, for review.')) {
      return this.popup('Copying', 'Copying…', async () => {
        const result = await this.api('POST', '/copy', { connectionId: this.connectionId, shareId: d.copy })
        await this.loadForms(this.cursor)
        return renderCopyDialog(result)
      })
    }
  }

})

if (typeof module !== 'undefined') module.exports = { escape, renderConnections, renderForms, renderPrintout, renderCopyResult, renderDialog, renderPreviewDialog, renderCopyDialog, renderKeyForm, formsQuery, errorText }

})()
