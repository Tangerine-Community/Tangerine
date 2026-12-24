/** The PWA start page (client/pwa-tools/updater-app) installs, updates and opens a release; it runs here against a fake browser. */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const TOOLS = path.join(__dirname, '../../../client/pwa-tools')
const read = (file) => fs.readFileSync(path.join(TOOLS, file), 'utf8')
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

/**
 * Loads the page script.
 * @param {object} options stored: release on the device; served: release on the server, null when offline; register: 'ok' or 'fail'
 */
async function open ({ stored = null, served = 'new', register = 'ok', userAgent = 'Windows' } = {}) {
  const html = read('updater-app/index.html')
  const elements = {}
  for (const [tag, id] of [...html.matchAll(/<[a-z]+[^>]*\bid="([^"]+)"[^>]*>/g)].map(m => [m[0], m[1]])) {
    elements[id] = { hidden: /\shidden\b/.test(tag), textContent: '', href: '', style: {}, addEventListener () {} }
  }
  const store = stored ? { 'release-uuid': stored } : {}
  const registration = { scope: 'https://x/pwa/', installing: {} }
  const registered = []
  const timers = []
  const location = { origin: 'https://x', pathname: '/pwa/', href: 'https://x/pwa/', reload () {} }
  const context = vm.createContext({
    console: { log () {}, error () {} },
    setTimeout: (fn) => timers.push(fn),
    fetch: async () => { if (served === null) throw new TypeError('offline'); return { text: async () => `${served}\n` } },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v } },
    navigator: {
      userAgent,
      storage: { persist: async () => false },
      serviceWorker: { register: async (url) => { registered.push(url); if (register === 'fail') throw new Error('no'); return registration } }
    },
    document: { getElementById: id => { if (!elements[id]) throw new Error(`no element ${id}`); return elements[id] } },
    location
  })
  context.window = context
  vm.runInContext(read('updater-app/app-updater.js'), context)
  await settle()
  return {
    elements, store, registered, location,
    worker (state) { registration.onupdatefound(); registration.installing.state = state; registration.installing.onstatechange() },
    runTimers () { while (timers.length) timers.shift()() }
  }
}

it('first install: keeps the release and links to it', async () => {
  const page = await open()
  expect(page.registered).toEqual(['new.js'])
  expect(page.store['release-uuid']).toBeUndefined()
  page.worker('installed')
  expect(page.store['release-uuid']).toBe('new')
  expect(page.elements.message.textContent).toMatch(/has been installed/)
  expect(page.elements.proceed.hidden).toBe(false)
  expect(page.elements['proceed-link'].href).toBe('new/app/index.html')
})

it('first install on Android: asks to add it to the home screen', async () => {
  const page = await open({ userAgent: 'Linux; Android 14' })
  page.worker('installed')
  expect(page.elements.message.textContent).toMatch(/Add to homescreen/)
  expect(page.elements.proceed.hidden).toBe(true)
})

it('update: opens the update page of the new release', async () => {
  const page = await open({ stored: 'old' })
  expect(page.registered).toEqual(['new.js'])
  page.worker('installed')
  page.runTimers()
  expect(page.store['release-uuid']).toBe('new')
  expect(page.location.href).toBe('https://x/pwa/new/app/index.html#/update')
})

it('no update: opens the release on the device', async () => {
  const page = await open({ stored: 'new' })
  expect(page.registered).toEqual([])
  page.runTimers()
  expect(page.location.href).toBe('https://x/pwa/new/app/index.html')
})

it('offline: links to the release on the device', async () => {
  const page = await open({ stored: 'old', served: null })
  expect(page.elements['no-connection'].hidden).toBe(false)
  expect(page.elements['no-connection-link'].href).toBe('old/app/index.html')
})

it('offline with no release on the device: says the installation failed', async () => {
  const page = await open({ served: null })
  expect(page.elements['install-failed'].hidden).toBe(false)
  expect(page.elements['no-connection'].hidden).toBe(true)
})

it.each([['registration fails', 'fail'], ['the download fails', 'ok']])('update when %s: keeps the old release', async (_, register) => {
  const page = await open({ stored: 'old', register })
  if (register === 'ok') page.worker('redundant')
  expect(page.store['release-uuid']).toBe('old')
  expect(page.elements['update-failed'].hidden).toBe(false)
  expect(page.elements['update-failed-link'].href).toBe('old/app/index.html')
})

it('first install when the download fails: offers a reload', async () => {
  const page = await open()
  page.worker('redundant')
  expect(page.store['release-uuid']).toBeUndefined()
  expect(page.elements['install-failed'].hidden).toBe(false)
})

it('the new service worker deletes the old file store of its own group only', async () => {
  const deleted = []
  let done
  const listeners = {}
  vm.runInNewContext(read('service-worker-generator/remove-old-cache.js'), {
    self: { registration: { scope: 'https://x/a/' }, addEventListener: (name, fn) => { listeners[name] = fn } },
    caches: { delete: async (name) => { deleted.push(name) } }
  })
  listeners.activate({ waitUntil: (promise) => { done = promise } })
  await done
  expect(deleted).toEqual(['workbox-precaching-revisioned-v1-https://x/a/'])
})
