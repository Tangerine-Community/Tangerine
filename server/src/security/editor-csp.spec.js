/**
 * Content-Security-Policy on the editor shell: an injected `<img onerror=...>` or `javascript:` URL must not run, while the editor's
 * own scripts, group same-origin scripts and tangy-form's eval'd logic keep working. Only editor HTML carries it, not the tablet PWA.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const express = require('express')
const request = require('supertest')
const { EDITOR_CSP, setEditorCsp } = require('./editor-csp.js')

const sha = s => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`
const directive = (policy, name) => (policy.split(';').map(d => d.trim()).find(d => d.startsWith(name + ' ')) || '')

describe('editor Content-Security-Policy', () => {
  let dir, app

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-csp-'))
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>Editor</title>')
    fs.writeFileSync(path.join(dir, 'main.js'), 'console.log(1)')
    app = express()
    app.use('/', express.static(dir, { setHeaders: setEditorCsp }))
  })

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('sends the policy on the editor index.html, and still serves the page', async () => {
    const res = await request(app).get('/')
    expect(res.status).toBe(200)
    expect(res.text).toContain('<title>Editor</title>')
    expect(res.headers['content-security-policy']).toBe(EDITOR_CSP)
  })

  it('refuses inline script and plugins, so an injected onerror handler cannot run', () => {
    const scriptSrc = directive(EDITOR_CSP, 'script-src')
    expect(scriptSrc).toContain("'self'")
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toMatch(/(^|\s)(\*|https?:|data:|blob:)(\s|$)/)
    expect(directive(EDITOR_CSP, 'object-src')).toBe("object-src 'none'")
    expect(directive(EDITOR_CSP, 'base-uri')).toBe("base-uri 'self'")
  })

  it("admits what the editor needs: tangy-form's eval and the two inline handlers it ships", () => {
    const scriptSrc = directive(EDITOR_CSP, 'script-src')
    expect(scriptSrc).toContain("'unsafe-eval'")
    expect(scriptSrc).toContain("'unsafe-hashes'")
    // Angular's critical-CSS loader in the built index.html: <link ... onload="this.media='all'">
    expect(scriptSrc).toContain(sha("this.media='all'"))
    // Legacy Devices screen button (editor group-devices.component.ts).
    expect(scriptSrc).toContain(sha('window.calculateDownSyncSize()'))
  })

  it('admits every inline handler in the editor index.html, so no page logs a CSP violation', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../../editor/src/index.html'), 'utf8')
    const handlers = [...html.matchAll(/\son[a-z]+="([^"]*)"/g)].map(m => m[1])
    const scriptSrc = directive(EDITOR_CSP, 'script-src')
    for (const h of handlers) expect(scriptSrc).toContain(sha(h))
  })

  it("admits the form editor's Ace syntax-check worker, which starts from a blob: URL", () => {
    // Without worker-src, workers fall back to script-src, which refuses blob: (seen on the rig).
    // Only script that is already running can create a blob: worker, so this admits no injected markup.
    const workerSrc = directive(EDITOR_CSP, 'worker-src')
    expect(workerSrc).toBe("worker-src 'self' blob:")
    expect(directive(EDITOR_CSP, 'script-src')).not.toContain('blob:')
  })

  it('lets the editor talk only to its own server, so a form script cannot send data elsewhere', () => {
    // fetch, XHR, sendBeacon and WebSocket all fall under connect-src. The editor calls only
    // same-origin paths (/api, /editor, /group-device-manage, ...), so 'self' admits all of them.
    expect(directive(EDITOR_CSP, 'connect-src')).toBe("connect-src 'self'")
  })

  it('leaves the script files themselves without a document policy', async () => {
    const res = await request(app).get('/main.js')
    expect(res.status).toBe(200)
    expect(res.headers['content-security-policy']).toBeUndefined()
  })

  it('is wired on both places express-app serves the editor build', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    const mounts = src.match(/express\.static\('\/tangerine\/editor\/dist\/tangerine-editor'[^)]*\)/g) || []
    expect(mounts.length).toBe(2)
    for (const m of mounts) expect(m).toContain('setHeaders: setEditorCsp')
  })
})
