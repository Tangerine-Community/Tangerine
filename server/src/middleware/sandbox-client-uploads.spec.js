/**
 * Every client-uploads response carries `Content-Security-Policy: sandbox`: media displays, an
 * uploaded document opens but runs no script as the editor.
 */
const express = require('express')
const request = require('supertest')
const fs = require('fs')
const os = require('os')
const path = require('path')
const sandboxClientUploads = require('./sandbox-client-uploads.js')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'b32-'))
fs.mkdirSync(path.join(root, 'client-uploads'))
fs.writeFileSync(path.join(root, 'client-uploads', 'x.html'), '<script>1</script>')
fs.writeFileSync(path.join(root, 'client-uploads', 'p.jpg'), 'JPEG')
fs.writeFileSync(path.join(root, 'form.html'), '<tangy-form></tangy-form>')

const app = express()
app.use(sandboxClientUploads)
app.use('/app/:group/assets', express.static(root))

describe('client-uploads are served sandboxed (#32)', () => {
  test('an uploaded html document is sandboxed', async () => {
    const res = await request(app).get('/app/g/assets/client-uploads/x.html')
    expect(res.status).toBe(200)
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/)
  })
  test('an encoded slash does not dodge the header', async () => {
    const res = await request(app).get('/app/g/assets/client-uploads%2Fx.html')
    if (res.status === 200) { expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/) }
  })
  test('an uploaded photo is still served (admit case)', async () => {
    const res = await request(app).get('/app/g/assets/client-uploads/p.jpg')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/^image\/jpeg/)
  })
  test('group content outside client-uploads is unchanged', async () => {
    const res = await request(app).get('/app/g/assets/form.html')
    expect(res.status).toBe(200)
    expect(res.headers['content-security-policy']).toBeUndefined()
  })
})

describe('express-app mounts the sandbox before every group-content mount', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
  const at = (s) => src.indexOf(s)
  test.each(["app.use('/app/:group/assets'", "app.use('/app/:group/files'", "app.use('/editor/:group/content'"])('%s', (mount) => {
    expect(at('app.use(sandboxClientUploads)')).toBeGreaterThan(-1)
    expect(at('app.use(sandboxClientUploads)')).toBeLessThan(at(mount))
  })
})

describe('finding 125: group media of a type off the allow-list is served sandboxed', () => {
  const mroot = fs.mkdtempSync(path.join(os.tmpdir(), 'f125-'))
  fs.mkdirSync(path.join(mroot, 'media'))
  fs.writeFileSync(path.join(mroot, 'media', 'old.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')
  fs.writeFileSync(path.join(mroot, 'media', 'p.png'), 'PNG')
  const mapp = express()
  mapp.use(sandboxClientUploads)
  mapp.use('/app/:group/assets', express.static(mroot))

  test('an svg already in media (uploaded before the allow-list) is sandboxed', async () => {
    const res = await request(mapp).get('/app/g/assets/media/old.svg')
    expect(res.status).toBe(200)
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/)
  })
  test('ADMIT: an allowed image is served as before, without the sandbox (a sandboxed PDF will not open in Chrome)', async () => {
    const res = await request(mapp).get('/app/g/assets/media/p.png')
    expect(res.status).toBe(200)
    expect(res.headers['content-security-policy']).toBeUndefined()
  })
})
