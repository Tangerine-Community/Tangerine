/**
 * Produce a blank TangyFormResponse using the same tangy-form build the tablets run: elements from the
 * group's released client (`polyfills-<hash>.js` defines the widget set, no app boot), markup from the group's live content.
 * Limit: `on-open` hooks need services missing here; their unfilled fields are reported, not swallowed.
 */

const CHANNELS = ['prod', 'qa']

/** Find the released client app for a group: which channel, which release, which polyfills bundle. */
export async function discoverRelease (group, { fetchImpl = fetch } = {}) {
  const tried = []
  for (const channel of CHANNELS) {
    const base = `/releases/${channel}/pwas/${group}`
    let uuid
    try {
      const response = await fetchImpl(`${base}/release-uuid.txt`)
      if (!response.ok) { tried.push(`${channel}: no release-uuid.txt (${response.status})`); continue }
      uuid = (await response.text()).trim()
    } catch (error) {
      tried.push(`${channel}: ${error.message}`)
      continue
    }

    const appBase = `${base}/${uuid}/app`
    const indexResponse = await fetchImpl(`${appBase}/index.html`)
    if (!indexResponse.ok) { tried.push(`${channel}/${uuid}: no app/index.html`); continue }
    const html = await indexResponse.text()
    // The bundle name is content-hashed by the Angular build, so it has to be read, never guessed.
    const match = html.match(/polyfills-[A-Za-z0-9_-]+\.js/)
    if (!match) { tried.push(`${channel}/${uuid}: no polyfills bundle in index.html`); continue }

    return { channel, uuid, appBase, polyfillsUrl: `${appBase}/${match[0]}` }
  }
  throw new Error('No released client app found for this group. Release the app first. Tried -- ' + tried.join('; '))
}

/**
 * Load the released tangy-form elements into a hidden iframe and hand back its window.
 *
 * An iframe, not this document: custom-element registrations are permanent and global, so loading
 * here would leave the editor with two competing `tangy-form` definitions.
 */
export async function loadRuntime (group, { timeout = 30000 } = {}) {
  const release = await discoverRelease(group)

  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  // Off-view but NOT off-screen. Chrome throttles requestAnimationFrame in an iframe positioned
  // outside the viewport, and tangy-form's own `afterNextRender` never fires -- which looks exactly
  // like a form that produced no response. Kept on screen at 1x1 and transparent instead.
  frame.style.cssText = 'position:fixed;width:1px;height:1px;left:0;top:0;border:0;opacity:0;pointer-events:none'
  document.body.appendChild(frame)

  const doc = frame.contentDocument
  doc.open()
  doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="host"></div></body></html>')
  doc.close()

  const errors = []
  frame.contentWindow.addEventListener('error', event => errors.push(String(event.message)))
  frame.contentWindow.addEventListener('unhandledrejection', event => errors.push(String(event.reason)))

  await new Promise((resolve, reject) => {
    const script = doc.createElement('script')
    script.type = 'module'
    script.src = release.polyfillsUrl
    script.onerror = () => reject(new Error(`Could not load ${release.polyfillsUrl}`))
    script.onload = resolve
    doc.head.appendChild(script)
  })

  // A module script's onload fires before the registrations it performs, so wait for the element.
  await withTimeout(frame.contentWindow.customElements.whenDefined('tangy-form'), timeout,
    'tangy-form was never defined by the released polyfills bundle')

  return {
    release,
    frame,
    errors,
    window: frame.contentWindow,
    document: doc,
    destroy: () => frame.remove()
  }
}

/**
 * Render one form in the runtime and return the response tangy-form built for it.
 *
 * @returns {{formId: string, response: object|null, errors: string[], onOpenRan: boolean}}
 */
export async function generateTemplate (runtime, group, formId, { timeout = 20000 } = {}) {
  const errors = []
  const before = runtime.errors.length

  const response = await fetch(`/app/${group}/assets/${formId}/form.html`)
  if (!response.ok) throw new Error(`No form.html for ${formId} (${response.status})`)
  const markup = await response.text()

  const host = runtime.document.getElementById('host')
  host.innerHTML = markup

  const formEl = host.querySelector('tangy-form')
  if (!formEl) throw new Error(`${formId}/form.html contains no <tangy-form> element`)

  // Elements set by innerHTML are upgraded asynchronously; force it, or `newResponse` below would
  // walk items that are still inert HTMLElements with no getProps().
  runtime.window.customElements.upgrade(host)
  await sleep(250)

  // tangy-form creates its own response after render if nobody assigned one, and assigning it fires
  // the `on-open` hook. So the response appearing is the signal that the form has fully opened.
  let template = null
  const deadline = Date.now() + timeout
  let forced = false
  while (Date.now() < deadline) {
    template = formEl.response
    if (template && Array.isArray(template.items) && template.items.length) break
    // Its own `afterNextRender` path is render-timing dependent and this frame is deliberately
    // invisible, so after a grace period do what the API documents for programmatic use.
    if (!forced && Date.now() > deadline - timeout + 2000 && typeof formEl.newResponse === 'function') {
      forced = true
      try { formEl.newResponse() } catch (error) { errors.push('newResponse: ' + error.message) }
    }
    await sleep(100)
  }

  const newErrors = runtime.errors.slice(before)
  if (!template) {
    throw new Error(`${formId} never produced a response within ${timeout}ms. ` +
      (newErrors.length ? 'Errors: ' + newErrors.join(' | ') : 'No errors were raised.'))
  }

  await fillInputs(runtime, formEl, template, errors)

  host.innerHTML = ''
  return {
    formId,
    response: JSON.parse(JSON.stringify(template)),
    // The form's fixed choices, so the mapping screen can offer them instead of writing a value the
    // form does not accept.
    options: optionsFromMarkup(markup),
    // Errors raised while the form opened ARE the finding: each one is on-open logic that a device
    // would have run and the importer must therefore do itself.
    errors: newErrors.concat(errors),
    onOpenRan: newErrors.length === 0
  }
}

/**
 * Put the inputs into a fresh response by opening each item and calling `submit()` (the device path;
 * `getMeta()` is lossy for options). Scoring items gain `_score*` inputs, so use only on registration-shaped forms.
 */
async function fillInputs (runtime, formEl, template, errors) {
  const items = [...formEl.querySelectorAll('tangy-form-item')]
  const propsById = new Map()

  for (const item of items) {
    try {
      item.open = true
      // The `open` observer is what stamps the template back into the light DOM. Call it directly
      // too: assigning the property does not always fire the observer in a frame this quiet.
      if (typeof item.onOpenChange === 'function') item.onOpenChange(true)
      await sleep(400)
      item.submit()
      await sleep(200)
      propsById.set(item.id, item.getProps())
    } catch (error) {
      errors.push(`${item.id}: ${error.message}`)
    }
  }

  for (const item of template.items) {
    const props = propsById.get(item.id)
    if (props && (props.inputs || []).length) item.inputs = props.inputs
  }
}

/**
 * The fixed options each option-bearing input offers, read from the form's markup (an unopened item's
 * live DOM has none); this is what makes value mapping (`F` to `1`) possible. Labels come along.
 *
 * @returns {object} `{gender: [{value: '1', label: 'Mwanamke'}, …]}` -- only inputs that HAVE options
 */
export function optionsFromMarkup (markup = '') {
  const parsed = new DOMParser().parseFromString(markup, 'text/html')
  const byName = {}
  // `querySelectorAll` does not descend into a <template> (its children live on `.content`).
  for (const root of rootsIncludingTemplates(parsed)) {
    // tangy-select, tangy-radio-buttons and tangy-checkboxes all express their choices as <option>.
    for (const element of root.querySelectorAll('[name]')) {
      const name = element.getAttribute('name')
      if (!name) continue
      const options = Array.from(element.querySelectorAll(':scope > option'))
      if (options.length === 0) continue
      byName[name] = options.map(option => ({
        value: option.getAttribute('value') === null ? option.textContent.trim() : option.getAttribute('value'),
        label: option.textContent.trim()
      }))
    }
  }
  return byName
}

/**
 * A parsed document plus the content of every `<template>` in it, nested ones included.
 *
 * Breadth-first over fragments rather than one `querySelectorAll`, because each fragment is its own
 * search root and a template inside a template is ordinary in generated form markup.
 */
function rootsIncludingTemplates (parsed) {
  const roots = [parsed]
  for (let index = 0; index < roots.length; index++) {
    for (const template of roots[index].querySelectorAll('template')) {
      if (template.content) roots.push(template.content)
    }
  }
  return roots
}

/** Every input across a response, flattened by name, so two templates can be compared. */
export function inputsByName (response) {
  const byName = new Map()
  for (const item of (response.items || [])) {
    for (const input of (item.inputs || [])) {
      byName.set(input.name, { itemId: item.id, input })
    }
  }
  return byName
}

/**
 * Compare a generated template against one captured from a real device.
 *
 * The delta is the point of the whole exercise: inputs the device has and we do not, plus values it
 * filled and we left empty, are exactly the on-open contribution the importer has to reproduce.
 */
export function diffTemplates (generated, sample) {
  const ours = inputsByName(generated)
  const theirs = inputsByName(sample)

  const missingFromOurs = []
  const extraInOurs = []
  const valueDifferences = []
  const optionsDifferences = []

  for (const [name, { itemId, input }] of theirs) {
    if (!ours.has(name)) { missingFromOurs.push({ name, itemId }); continue }
    const mine = ours.get(name).input
    if (JSON.stringify(mine.value) !== JSON.stringify(input.value)) {
      valueDifferences.push({ name, itemId, ours: mine.value, device: input.value })
    }
    const myOptions = (mine.options || []).length
    const theirOptions = (input.options || []).length
    if (myOptions !== theirOptions) {
      optionsDifferences.push({ name, itemId, ours: myOptions, device: theirOptions })
    }
  }
  for (const [name, { itemId }] of ours) {
    if (!theirs.has(name)) extraInOurs.push({ name, itemId })
  }

  const topLevel = []
  const keys = new Set([...Object.keys(generated), ...Object.keys(sample)])
  for (const key of keys) {
    if (key === 'items' || key === 'form') continue
    const a = JSON.stringify(generated[key])
    const b = JSON.stringify(sample[key])
    if (a !== b) topLevel.push({ key, ours: generated[key], device: sample[key] })
  }

  return {
    identical: !missingFromOurs.length && !extraInOurs.length && !valueDifferences.length && !optionsDifferences.length,
    inputCounts: { ours: ours.size, device: theirs.size },
    missingFromOurs,
    extraInOurs,
    valueDifferences,
    optionsDifferences,
    topLevel
  }
}

function sleep (ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

function withTimeout (promise, ms, message) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms))
  ])
}
