/** the sandbox CSP must not depend on the path's letter case. */
const express = require('express')
const request = require('supertest')
const fs = require('fs')
const os = require('os')
const path = require('path')
const sandboxClientUploads = require('./sandbox-client-uploads.js')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mixed-case-'))
fs.mkdirSync(path.join(root, 'client-uploads'))
fs.writeFileSync(path.join(root, 'client-uploads', 'x.html'), '<script>1</script>')
const app = express()
app.use(sandboxClientUploads)
app.use('/app/:group/assets', express.static(root))
// Case-insensitive filesystem stand-in (Windows/macOS hosts serve Client-Uploads from client-uploads).
app.use('/app/:group/assets', (req, res) => res.type('html').send('<script>1</script>'))

describe('client-uploads sandbox, path case', () => {
  it('admit: lowercase client-uploads gets the sandbox CSP', async () => {
    const res = await request(app).get('/app/g/assets/client-uploads/x.html')
    expect(res.status).toBe(200)
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/)
  })
  it('mixed-case Client-Uploads gets the sandbox CSP', async () => {
    const res = await request(app).get('/app/g/assets/Client-Uploads/x.html')
    expect(res.status).toBe(200)
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/)
  })
})
