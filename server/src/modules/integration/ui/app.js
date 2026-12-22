/**
 * The integration screen's logic, kept in its own file: the module host re-injects only `<script src>` tags (inline scripts never run).
 * It is a custom element because the host loads each bundle once per session, and a defined element upgrades on every re-injection.
 */
// IIFE: the top-level names here must never land on the editor shell globals.
(function () {
// One copy for every module screen, loaded by index.html before this file (util/module-ui-helpers.js).
const { escape, groupIdFromUrl } = globalThis.TangerineModuleUi

customElements.define('integration-status', class extends HTMLElement {

  connectedCallback () {
    // The group id is in the path of both the editor shell route (in the hash) and the direct UI route; `location.href` covers both.
    const groupId = groupIdFromUrl(location.href)
    this.innerHTML = '<div class="sub" id="group"></div><div id="content">Loading…</div>'
    const el = this.querySelector('#content')
    this.querySelector('#group').textContent = groupId || 'no group in the URL'
    load(groupId, el).catch(error => { el.textContent = `Could not load: ${error.message}` })
  }

})

const row = (label, value) => `<tr><th>${escape(label)}</th><td>${value}</td></tr>`
const code = (value) => `<code>${escape(value)}</code>`
const list = (values) => (values || []).map(code).join(', ') || '<span class="muted">none</span>'

function renderInput (input) {
  const aggregates = (input.aggregate || [])
    .map(a => `${escape(a.as)} = ${escape(a.fn)}(${escape(a.field || a.value || '')})`)
    .join('<br>')
  return `<tr>
    <th>${code(input.id)}</th>
    <td>
      matches ${code(JSON.stringify(input.match || {}))}
      ${input.where ? `<br>where ${code(JSON.stringify(input.where))}` : ''}
      <div class="muted" style="margin-top:6px">${aggregates || 'no aggregates'}</div>
    </td>
  </tr>`
}

function renderPipeline (pipeline) {
  const correlate = (pipeline.correlate || {}).levels || []
  const enabled = pipeline.enabled !== false
  return `<div class="card">
    <h3>${escape(pipeline.id || pipeline._id)}
      <span class="pill ${enabled ? 'on' : 'off'}">${enabled ? 'enabled' : 'disabled'}</span></h3>
    <div class="muted">${escape(pipeline._id)}</div>
    <table>
      ${row('Source group', code((pipeline.source || {}).groupId || '-'))}
      ${row('Destination group', code((pipeline.destination || {}).groupId || '-'))}
      ${row('Destination form', code((pipeline.destination || {}).formId || '-'))}
      ${row('Digest per', list(correlate) + ' <span class="muted">- one document per (level, node), stamped with its full location ancestry</span>')}
      ${row('Location levels', list(pipeline.locationLevels))}
      ${row('Rows grouped by', code(JSON.stringify(pipeline.partitionBy || {})))}
      ${row('Periods', list(pipeline.periods))}
      ${row('Retained', code(JSON.stringify(pipeline.retain || {})))}
      ${pipeline.where ? row('Pipeline-wide filter', code(JSON.stringify(pipeline.where))) : ''}
      ${row('Max document bytes', code(((pipeline.errors || {}).maxDocBytes) || 'unbounded'))}
    </table>
    <h2 style="font-size:15px">Inputs</h2>
    <table>${(pipeline.inputs || []).map(renderInput).join('')}</table>
    <details style="margin-top:12px"><summary>Raw definition</summary>
      <pre>${escape(JSON.stringify(pipeline, null, 2))}</pre></details>
    <div style="margin-top:12px">
      <button class="btn edit" data-id="${escape(shortId(pipeline._id))}">Edit</button>
      <button class="btn danger delete" data-id="${escape(shortId(pipeline._id))}">Delete</button>
    </div>
  </div>`
}

function renderMarker (marker) {
  if (!marker) {
    return `<div class="card warn"><h3>No marker document</h3>
      <div class="muted">The module has not been enabled on this group, or the install did not
      finish. The worker's pre-flight refuses without the location snapshot.</div></div>`
  }
  const locations = marker.locations || {}
  const counts = Object.entries(locations.nodesByLevel || {})
    .map(([level, nodes]) => `${escape(level)} <span class="muted">${nodes.length}</span>`).join(' &middot; ')
  const status = marker.status || {}
  return `<div class="card">
    <h3>This group</h3>
    <table>
      ${row('Installed', escape(marker.installedAt || '-'))}
      ${row('Location levels', list(locations.levels))}
      ${row('Nodes on the list', counts || '<span class="muted">none</span>')}
      ${row('Snapshot taken', escape(locations.stampedAt || '-'))}
      ${row('Worker last seen', escape(status.endTime || 'never - the worker has not reported'))}
      ${row('Lag', escape(status.lag === undefined ? '-' : status.lag))}
      ${row('Dead letters', escape(status.deadLetterCount === undefined ? '-' : status.deadLetterCount))}
      ${status.lastError ? row('Last error', code(status.lastError)) : ''}
    </table>
  </div>`
}

// Authoring half: a field picker over a fixed aggregation allow-list, no user-written transform code
// (the worker holds CouchDB admin). Every offered function is order-independent, so the UI cannot break `rollup`'s invariant.

const AGGREGATES = {
  count: { fields: [], hint: 'rows in the slot; with a field, rows where it is set' },
  sum: { fields: ['field'], hint: 'adds the field across rows' },
  min: { fields: ['field'], hint: 'smallest value' },
  max: { fields: ['field'], hint: 'largest value' },
  avg: { fields: ['field'], hint: 'stores {sum, n} and divides at the end' },
  distinctCount: { fields: ['field'], hint: 'distinct values; approx past 1000' },
  rate: { fields: ['numerator', 'denominator'], hint: 'sum(numerator) / sum(denominator)' },
  latestBy: { fields: ['field', 'value'], hint: 'field = the timestamp to max over, value = what to keep' }
}

const shortId = (docId) => String(docId || '').replace(/^integration-pipeline:/, '')

const SKELETON = () => ({
  enabled: true,
  source: { groupId: '' },
  destination: { formId: 'integration-digest' },
  output: { kind: 'digest' },
  correlate: { by: 'location', levels: ['School'] },
  partitionBy: { by: 'location', level: 'teacher', fallback: 'createdBy' },
  periods: ['current', 'week', 'month'],
  retain: { week: 8, month: 12 },
  inputs: [{ id: 'input1', match: { 'form.id': '' }, aggregate: [{ fn: 'count', as: 'n' }] }]
})

const aggregateRow = (agg, index) => {
  const spec = AGGREGATES[agg.fn] || AGGREGATES.count
  const refs = spec.fields.map(name =>
    '<input class="ref" data-agg="' + index + '" data-name="' + name +
    '" placeholder="' + name + ' -- doc:path or input:name" value="' + escape(agg[name] || '') + '">').join(' ')
  const options = Object.keys(AGGREGATES).map(fn =>
    '<option value="' + fn + '"' + (fn === agg.fn ? ' selected' : '') + '>' + fn + '</option>').join('')
  return '<div class="aggrow" data-agg="' + index + '">' +
    '<input class="as" data-agg="' + index + '" placeholder="name in the rollup" value="' + escape(agg.as || '') + '">' +
    '<select class="fn" data-agg="' + index + '">' + options + '</select>' + refs +
    '<button class="btn small danger rmagg" data-agg="' + index + '">remove</button>' +
    '<div class="muted">' + escape(spec.hint) + '</div></div>'
}

/**
 * One input block. `match` selects the document type (a form id or Teach type), `where` narrows within it.
 * Field refs use `doc:<path>` (the default) or `input:<name>` (answers live in `items[].inputs[]`).
 */
const inputBlock = (input, index) =>
  '<div class="inputblock" data-input="' + index + '">' +
    '<div class="inputhead">' +
      '<input class="iid" data-input="' + index + '" placeholder="input id" value="' + escape(input.id || '') + '">' +
      '<button class="btn small danger rminput" data-input="' + index + '">remove input</button>' +
    '</div>' +
    '<label>Source form or type <span class="muted">what this input reads -- one of them, not both</span></label>' +
    '<div><input class="matchform" data-input="' + index + '" placeholder="form.id e.g. evaluation" value="' +
      escape(firstOf(input.match, FORM_KEYS)) + '">' +
    '<input class="matchtype" data-input="' + index + '" placeholder="type e.g. usage-log" value="' +
      escape(firstOf(input.match, TYPE_KEYS)) + '"></div>' +
    '<label>Extra filter <span class="muted">JSON; Mango operators $eq $ne $in $nin $gt $gte $lt $lte $exists</span></label>' +
    '<input class="where" data-input="' + index + '" placeholder=\'{"input:type": "session"}\' value="' +
      escape(input.where ? JSON.stringify(input.where) : '') + '">' +
    '<label>Aggregates</label>' +
    (input.aggregate || []).map(aggregateRow).join('') +
    '<button class="btn small addagg" data-input="' + index + '">+ aggregate</button>' +
  '</div>'

/** The editor's DOM read into plain values -- what the author can see, and nothing else. */
function readFields (root) {
  const value = (selector) => ((root.querySelector(selector) || {}).value || '').trim()
  const csv = (selector) => value(selector).split(',').map(s => s.trim()).filter(Boolean)
  return {
    source: value('#f-source'),
    form: value('#f-form'),
    enabled: !!(root.querySelector('#f-enabled') || {}).checked,
    levels: csv('#f-levels'),
    periods: csv('#f-periods'),
    partition: value('#f-partition'),
    fallback: value('#f-fallback'),
    inputs: [].slice.call(root.querySelectorAll('.inputblock')).map(function (block) {
      const index = block.getAttribute('data-input')
      const get = (cls) => ((block.querySelector('.' + cls + '[data-input="' + index + '"]') || {}).value || '').trim()
      return {
        id: get('iid'),
        matchForm: get('matchform'),
        matchType: get('matchtype'),
        where: get('where'),
        aggregates: [].slice.call(block.querySelectorAll('.aggrow')).map(function (rowEl) {
          const i = rowEl.getAttribute('data-agg')
          const pick = (cls) => ((rowEl.querySelector('.' + cls + '[data-agg="' + i + '"]') || {}).value || '').trim()
          const refs = {}
          const refEls = rowEl.querySelectorAll('.ref[data-agg="' + i + '"]')
          for (let n = 0; n < refEls.length; n++) {
            if (refEls[n].value.trim()) refs[refEls[n].getAttribute('data-name')] = refEls[n].value.trim()
          }
          return { fn: pick('fn'), as: pick('as'), refs: refs }
        })
      }
    })
  }
}

// A match key may be stored bare or with the `doc:` namespace; both read the same field.
const FORM_KEYS = ['form.id', 'doc:form.id']
const TYPE_KEYS = ['type', 'doc:type']
const firstOf = (match, keys) => keys.map(k => (match || {})[k]).find(Boolean) || ''

/** Set one match field, keeping whichever spelling was stored; an empty value removes it. */
function putMatch (match, keys, value) {
  const key = keys.find(k => k in match) || keys[0]
  for (const k of keys) delete match[k]
  if (value) match[key] = value
}

// Every field-reference name any aggregate takes. A change of `fn` must not leave the old one's.
const REF_NAMES = Object.keys(AGGREGATES).reduce((names, fn) => names.concat(AGGREGATES[fn].fields), [])

// The set-or-delete for an optional key the form shows as a box: an emptied box removes the key.
const setOrDelete = (target, key, value) => { if (value) target[key] = value; else delete target[key] }

/**
 * The editor's values laid OVER `base`. A bad JSON filter THROWS rather than being dropped.
 *
 * - Merge, never rebuild: the form shows only a subset of the definition, so inputs and aggregates are matched to `base` by position.
 */
function mergeDefinition (base, fields) {
  const definition = JSON.parse(JSON.stringify(base))
  definition.source = Object.assign({}, definition.source, { groupId: fields.source })
  definition.destination = Object.assign({}, definition.destination, { formId: fields.form })
  // `output` has no box, so it is left as stored: absent already means a digest (`pipeline.js`), and
  // forcing `digest` over another kind would turn a definition the worker refuses into one it runs.
  definition.enabled = fields.enabled
  definition.correlate = Object.assign({}, definition.correlate, { by: 'location', levels: fields.levels })
  definition.periods = fields.periods
  definition.partitionBy = Object.assign({}, definition.partitionBy, { by: 'location' })
  setOrDelete(definition.partitionBy, 'level', fields.partition)
  setOrDelete(definition.partitionBy, 'fallback', fields.fallback)

  const baseInputs = definition.inputs || []
  definition.inputs = fields.inputs.map(function (field, i) {
    const input = Object.assign({}, baseInputs[i], { id: field.id })
    input.match = Object.assign({}, input.match)
    putMatch(input.match, FORM_KEYS, field.matchForm)
    putMatch(input.match, TYPE_KEYS, field.matchType)
    if (field.where) input.where = JSON.parse(field.where)
    else delete input.where
    const baseAggregates = input.aggregate || []
    input.aggregate = field.aggregates.map(function (a, j) {
      const agg = Object.assign({}, baseAggregates[j], { fn: a.fn, as: a.as })
      for (const name of REF_NAMES) delete agg[name]
      return Object.assign(agg, a.refs)
    })
    return input
  })
  return definition
}

// Keys the server stamps on every PUT (`routes.js`); showing them in the JSON editor invites edits
// that are thrown away.
const SERVER_KEYS = ['_id', '_rev', 'id', 'type', 'updatedAt', 'updatedBy']

function rawDefinition (definition) {
  const shown = Object.assign({}, definition)
  for (const key of SERVER_KEYS) delete shown[key]
  return JSON.stringify(shown, null, 2)
}

const readEditor = (root, base) => mergeDefinition(base, readFields(root))

function editorMarkup (id, definition, isNew) {
  const partition = definition.partitionBy || {}
  return '<div class="card editor">' +
    '<h3>' + (isNew ? 'New pipeline' : 'Edit ' + escape(id)) + '</h3>' +
    '<label>Definition id <span class="muted">letters, numbers, dot, dash, underscore</span></label>' +
    '<input id="f-id" value="' + escape(id) + '"' + (isNew ? '' : ' readonly') + '>' +
    '<label>Source group id <span class="muted">you must hold can_access_data there; checked on save</span></label>' +
    '<input id="f-source" value="' + escape((definition.source || {}).groupId || '') + '" placeholder="group-...">' +
    '<label>Destination form</label>' +
    '<input id="f-form" value="' + escape((definition.destination || {}).formId || 'integration-digest') + '">' +
    '<label>Digest per level <span class="muted">comma separated; one document per (level, node)</span></label>' +
    '<input id="f-levels" value="' + escape(((definition.correlate || {}).levels || []).join(', ')) + '">' +
    '<label>Rows grouped by <span class="muted">a location level, then a fallback field reference</span></label>' +
    '<div><input id="f-partition" value="' + escape(partition.level || '') + '" placeholder="teacher">' +
    '<input id="f-fallback" value="' + escape(partition.fallback || '') + '" placeholder="createdBy"></div>' +
    '<label>Periods <span class="muted">comma separated</span></label>' +
    '<input id="f-periods" value="' + escape((definition.periods || []).join(', ')) + '">' +
    '<label><input type="checkbox" id="f-enabled"' + (definition.enabled !== false ? ' checked' : '') + '> enabled</label>' +
    '<h2 style="font-size:15px">Inputs</h2>' +
    '<div id="inputs">' + (definition.inputs || []).map(inputBlock).join('') + '</div>' +
    '<button class="btn small addinput">+ input</button>' +
    '<div style="margin-top:16px"><button class="btn save">Save</button>' +
    '<button class="btn rawedit">Edit as JSON</button>' +
    '<button class="btn cancel">Cancel</button>' +
    '<span id="saveerror" class="muted"></span></div></div>'
}

/**
 * The JSON editor: the whole definition, for the keys the form has no box for (`labelField`, `label`,
 * per-input `periods`, `rollingDays`, ...). Server-stamped keys are left out; the route sets them.
 */
function rawMarkup (id, definition, isNew) {
  return '<div class="card editor">' +
    '<h3>' + (isNew ? 'New pipeline' : 'Edit ' + escape(id)) + ' <span class="muted">as JSON</span></h3>' +
    '<label>Definition id <span class="muted">letters, numbers, dot, dash, underscore</span></label>' +
    '<input id="f-id" value="' + escape(id) + '"' + (isNew ? '' : ' readonly') + '>' +
    '<label>Definition</label>' +
    '<textarea id="f-raw" spellcheck="false" style="width:100%;min-height:420px;font-family:monospace;font-size:12px">' +
      escape(rawDefinition(definition)) + '</textarea>' +
    '<div style="margin-top:16px"><button class="btn save">Save</button>' +
    '<button class="btn formedit">Back to form</button>' +
    '<button class="btn cancel">Cancel</button>' +
    '<span id="saveerror" class="muted"></span></div></div>'
}

/** PUT one definition. Shared by the form and the JSON editor so both refuse the same way. */
async function putDefinition (host, body, problem) {
  const saveId = ((host.querySelector('#f-id') || {}).value || '').trim()
  const response = await fetch('/api/' + host.groupId + '/integration/pipelines/' + encodeURIComponent(saveId), {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    // The dual-group refusal is the one worth naming separately: the destination gate PASSED and the
    // source check did not, which is a different fix from "you cannot configure this group".
    const detail = await response.json().catch(() => ({}))
    problem.textContent = response.status === 403
      ? (detail.error === 'no-source-access'
          ? 'You do not hold can_access_data on ' + (detail.group || 'the source group') + '.'
          : 'You do not hold can_configure_integration on this group.')
      : 'Refused (' + response.status + '): ' + (detail.error || 'unknown')
    return
  }
  host.dispatchEvent(new CustomEvent('done', { bubbles: true }))
}

function openRaw (host, id, definition, isNew) {
  host.innerHTML = rawMarkup(id, definition, isNew)
  const problem = host.querySelector('#saveerror')
  const parsed = () => {
    problem.textContent = ''
    try {
      const value = JSON.parse(host.querySelector('#f-raw').value)
      if (value && typeof value === 'object' && !Array.isArray(value)) return value
      problem.textContent = 'The definition must be a JSON object.'
    } catch (parseError) {
      problem.textContent = 'Not valid JSON: ' + parseError.message
    }
    return null
  }
  const currentId = () => (host.querySelector('#f-id') || {}).value || id

  host.querySelector('.cancel').addEventListener('click', () => { host.innerHTML = '' })
  host.querySelector('.formedit').addEventListener('click', () => {
    const value = parsed()
    if (value) openEditor(host, currentId(), value, isNew)
  })
  host.querySelector('.save').addEventListener('click', () => {
    const value = parsed()
    if (value) putDefinition(host, value, problem)
  })
}

/**
 * Paint the editor and wire it. Structural controls re-read the current DOM into a definition and re-open,
 * so typed input survives and a changed `fn` rebuilds its row.
 */
function openEditor (host, id, definition, isNew) {
  host.innerHTML = editorMarkup(id, definition, isNew)
  const reopen = (mutate) => {
    let next
    try { next = readEditor(host, definition) } catch (error) { next = definition }
    if (mutate) mutate(next)
    openEditor(host, ((host.querySelector('#f-id') || {}).value || id), next, isNew)
  }

  host.querySelector('.addinput').addEventListener('click', () => reopen(next => {
    next.inputs.push({ id: 'input' + (next.inputs.length + 1), match: {}, aggregate: [{ fn: 'count', as: 'n' }] })
  }))

  const removeInput = host.querySelectorAll('.rminput')
  for (let i = 0; i < removeInput.length; i++) {
    const at = Number(removeInput[i].getAttribute('data-input'))
    removeInput[i].addEventListener('click', () => reopen(next => { next.inputs.splice(at, 1) }))
  }

  const blocks = host.querySelectorAll('.inputblock')
  for (let b = 0; b < blocks.length; b++) {
    const index = Number(blocks[b].getAttribute('data-input'))
    blocks[b].querySelector('.addagg').addEventListener('click', () => reopen(next => {
      next.inputs[index].aggregate.push({ fn: 'count', as: '' })
    }))
    const removeAgg = blocks[b].querySelectorAll('.rmagg')
    for (let a = 0; a < removeAgg.length; a++) {
      const at = Number(removeAgg[a].getAttribute('data-agg'))
      removeAgg[a].addEventListener('click', () => reopen(next => { next.inputs[index].aggregate.splice(at, 1) }))
    }
    const functions = blocks[b].querySelectorAll('.fn')
    for (let f = 0; f < functions.length; f++) functions[f].addEventListener('change', () => reopen(null))
  }

  host.querySelector('.cancel').addEventListener('click', () => { host.innerHTML = '' })

  // Read the form first, so the JSON editor opens on what the author has typed, not on the original.
  const readOrComplain = () => {
    const problem = host.querySelector('#saveerror')
    problem.textContent = ''
    try {
      return readEditor(host, definition)
    } catch (parseError) {
      problem.textContent = 'A filter is not valid JSON: ' + parseError.message
      return null
    }
  }

  host.querySelector('.rawedit').addEventListener('click', () => {
    const next = readOrComplain()
    if (next) openRaw(host, ((host.querySelector('#f-id') || {}).value || id), next, isNew)
  })

  host.querySelector('.save').addEventListener('click', () => {
    const body = readOrComplain()
    if (body) putDefinition(host, body, host.querySelector('#saveerror'))
  })
}

/**
 * The dead-letter review listing: source documents the worker could not process (recorded and skipped, not retried).
 * Shows only the document id and reason, never contents: the reader may have no access to the source group.
 */
const DEAD_PAGE = 10

function renderDeadLetters (page) {
  if (page.definitionsDb === 'absent') return ''
  if (!page.deadLetters.length && !page.skip) {
    return `<h2>Skipped documents</h2>
      <div class="card"><div class="muted">None. Every source document the worker has read was either
      folded into a digest or deliberately ignored.</div></div>`
  }
  const rows = page.deadLetters.map(entry => `<tr>
      <td>${escape((entry.at || '').replace('T', ' ').replace(/..*$/, ''))}</td>
      <td>${code(entry.reason || 'unknown')}</td>
      <td>${code(entry.docId || '-')}</td>
      <td>${escape(entry.pipelineId || '-')}</td>
    </tr>`).join('')
  const from = page.skip + 1
  const to = page.skip + page.deadLetters.length
  return `<h2>Skipped documents</h2>
    <div class="card">
      <div class="muted">Documents the worker could not process. Each was recorded and skipped so the
        rest of the feed kept moving. Fix the cause, then replay by document id.</div>
      <table class="deadtable">
        <tr><th>When</th><th>Reason</th><th>Source document</th><th>Pipeline</th></tr>
        ${rows}
      </table>
      <div class="pager">
        <button class="btn deadprev"${page.skip ? '' : ' disabled'}>&larr; Newer</button>
        <span class="muted">${from}-${to}</span>
        <button class="btn deadnext"${page.hasMore ? '' : ' disabled'}>Older &rarr;</button>
      </div>
    </div>`
}

async function loadDeadLetters (groupId, el, skip) {
  const response = await fetch(
    `/api/${groupId}/integration/dead-letters?limit=${DEAD_PAGE}&skip=${skip}`,
    { credentials: 'same-origin' })
  if (!response.ok) { el.innerHTML = ''; return }
  const page = await response.json()
  el.innerHTML = renderDeadLetters(page)
  const prev = el.querySelector('.deadprev')
  const next = el.querySelector('.deadnext')
  if (prev) prev.addEventListener('click', () => loadDeadLetters(groupId, el, Math.max(skip - DEAD_PAGE, 0)))
  if (next) next.addEventListener('click', () => loadDeadLetters(groupId, el, skip + DEAD_PAGE))
}

async function load (groupId, el) {
  if (!groupId) { el.textContent = 'Open this screen from a group.'; return }
  const response = await fetch(`/api/${groupId}/integration/status`, { credentials: 'same-origin' })
  if (!response.ok) {
    el.innerHTML = `<div class="card warn"><h3>${response.status}</h3>
      <div class="muted">${response.status === 403
        ? 'You do not hold can_read_integration on this group.'
        : 'Could not read the integration status.'}</div></div>`
    return
  }
  const { marker, pipelines, definitionsDb } = await response.json()
  const missing = definitionsDb === 'absent'
    ? `<div class="card warn"><h3>No definitions database</h3>
        <div class="muted">This group has no <code>${escape(groupId)}-integration</code> database.
        Disable and re-enable the module to create it.</div></div>`
    : ''
  const none = (!pipelines || pipelines.length === 0) && !missing
    ? `<div class="card warn"><h3>No pipelines</h3><div class="muted">Nothing is configured to
        deliver a digest to this group yet. Definitions are documents in
        <code>${escape(groupId)}-integration</code>. Use <b>New pipeline</b> below.</div></div>`
    : ''
  el.innerHTML = renderMarker(marker) + `<h2>Pipelines</h2>` + missing + none +
    (pipelines || []).map(renderPipeline).join('') +
    '<div id="editorhost"></div><button class="btn addpipeline">+ New pipeline</button>' +
    '<div id="deadletters"></div>'

  // The editor host carries the group id so the save handler needs no closure over this scope,
  // and re-emits `done` so a save or a delete repaints from the SERVER rather than from the form.
  const host = el.querySelector('#editorhost')
  host.groupId = groupId
  loadDeadLetters(groupId, el.querySelector('#deadletters'), 0)

  const reload = () => load(groupId, el)
  host.addEventListener('done', reload)

  const byId = {}
  for (const pipeline of (pipelines || [])) byId[shortId(pipeline._id)] = pipeline

  el.querySelector('.addpipeline').addEventListener('click', () => openEditor(host, '', SKELETON(), true))

  for (const button of el.querySelectorAll('.edit')) {
    button.addEventListener('click', () => {
      const id = button.getAttribute('data-id')
      openEditor(host, id, byId[id], false)
    })
  }

  for (const button of el.querySelectorAll('.delete')) {
    button.addEventListener('click', async () => {
      const id = button.getAttribute('data-id')
      // Deleting a definition stops future digests; it does NOT remove digests already delivered to a
      // tablet -- revocation reaching a device is the accepted limit of this design. So it is
      // confirmed, and the confirmation says so rather than implying a clean-up that will not happen.
      if (!window.confirm(
        'Delete the pipeline definition "' + id + '"? Digests already delivered are not removed.')) return
      const response = await fetch('/api/' + groupId + '/integration/pipelines/' + encodeURIComponent(id),
        { method: 'DELETE', credentials: 'same-origin' })
      if (!response.ok) { window.alert('Could not delete (' + response.status + ').'); return }
      reload()
    })
  }
}

// Test seam: the browser loads this as a classic <script>, where `module` does not exist.
if (typeof module === 'object' && module.exports) module.exports = { mergeDefinition, editorMarkup, rawDefinition }

})()
