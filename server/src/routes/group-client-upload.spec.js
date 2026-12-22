/**
 * client-media-upload must limit multer size and count and remove the temp file on MD5 mismatch and error.
 * Mounted as express-app.js mounts it, with the gate stubbed and the temp and content dirs redirected to jest temp dirs.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const express = require('express')
const request = require('supertest')
const { limitedUpload } = require('../security/body-limits.js')
const handler = require('./group-client-upload.js')

const CONTENT_ROOT = path.resolve('/tangerine/client/content/groups')
const GROUP = 'group-dummy'

let tmpDir, contentDir

function redirect (p) {
  const resolved = path.resolve(String(p))
  return resolved.startsWith(CONTENT_ROOT) ? path.join(contentDir, resolved.slice(CONTENT_ROOT.length)) : p
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-upload-tmp-'))
  contentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-upload-content-'))
  const real = {
    mkdir: fs.promises.mkdir,
    rename: fs.promises.rename,
    copyFile: fs.promises.copyFile
  }
  jest.spyOn(fs.promises, 'mkdir').mockImplementation((p, o) => real.mkdir(redirect(p), o))
  jest.spyOn(fs.promises, 'rename').mockImplementation((a, b) => real.rename(a, redirect(b)))
  jest.spyOn(fs.promises, 'copyFile').mockImplementation((a, b) => real.copyFile(a, redirect(b)))
})

afterEach(() => {
  jest.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(contentDir, { recursive: true, force: true })
})

function appWith (upload) {
  const app = express()
  app.use('/app/:group/client-media-upload', (req, res, next) => next(), upload.any(), handler)
  return app
}

const md5 = buf => crypto.createHash('md5').update(buf).digest('hex')
const body = Buffer.from('dummy media bytes')

describe('client-media-upload', () => {
  it('admits a file whose md5 matches: 200, file in the content dir, temp dir empty', async () => {
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(body))
      .attach('media', body, 'photo.jpg')
    expect(res.status).toBe(200)
    expect(fs.readFileSync(path.join(contentDir, GROUP, 'client-uploads', 'photo.jpg'))).toEqual(body)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })

  it('refuses a wrong md5 with 400 and leaves no temp file', async () => {
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', 'not-the-md5')
      .attach('media', body, 'photo.jpg')
    expect(res.status).toBe(400)
    expect(fs.readdirSync(tmpDir)).toEqual([])
    expect(fs.existsSync(path.join(contentDir, GROUP, 'client-uploads', 'photo.jpg'))).toBe(false)
  })

  it('removes every temp file on the error path (500)', async () => {
    fs.promises.mkdir.mockRejectedValueOnce(new Error('disk full'))
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(body))
      .attach('media', body, 'a.jpg')
      .attach('media', body, 'b.jpg')
    expect(res.status).toBe(500)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })

  it('answers an oversize file with 413, not 500, and leaves no temp file', async () => {
    const res = await request(appWith(limitedUpload(tmpDir, { fileSize: 8 })))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(body))
      .attach('media', body, 'big.jpg')
    expect(res.status).toBe(413)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })

  it('the default parser caps the file count: too many files answers 413', async () => {
    let req = request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(body))
    for (let i = 0; i < 3; i++) { req = req.attach('media', body, `f${i}.jpg`) }
    const res = await req
    expect(res.status).toBe(413)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })

  // Both callers send one file and one md5 field per request; the caps bound one request's disk
  // use to 2 files and refuse a flood of fields or an oversized field.
  it('the default parser caps the field count: too many fields answers 413', async () => {
    let req = request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
    for (let i = 0; i < 11; i++) { req = req.field(`f${i}`, 'x') }
    const res = await req.attach('media', body, 'a.jpg')
    expect(res.status).toBe(413)
  })

  // Owner 2026-11-26: a tablet pushes only the media allow-list (util/media-types.js), the same list
  // as the editor media library. Recordings are .webm/.weba, photos .jpg/.png.
  it.each(['rec_r1.webm', 'rec_r1.weba', 'photo.png', 'scan.pdf'])('admits %s (admit case)', async (name) => {
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(body))
      .attach('media', body, name)
    expect(res.status).toBe(200)
    expect(fs.existsSync(path.join(contentDir, GROUP, 'client-uploads', name))).toBe(true)
  })

  it.each(['page.html', 'x.svg', 'run.js', 'data.csv', 'noext'])('refuses %s with 400, stores nothing, leaves no temp file', async (name) => {
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(body))
      .attach('media', body, name)
    expect(res.status).toBe(400)
    expect(res.text).toContain('File type not allowed')
    // A refused name is echoed back: as text, never as HTML.
    expect(res.headers['content-type']).toMatch(/^text\/plain/)
    expect(fs.existsSync(path.join(contentDir, GROUP, 'client-uploads', name))).toBe(false)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })

  // A tablet on tangy-form 4.52.1 names a recording with no extension. A real WebM stream still
  // uploads, renamed to what the CSV link looks for: audio .weba, video .webm.
  const ebml = Buffer.from([0x1A, 0x45, 0xDF, 0xA3])
  const oldAudio = Buffer.concat([ebml, Buffer.from('....webm....A_OPUS....')])
  const oldVideo = Buffer.concat([ebml, Buffer.from('....webm....V_VP8....A_OPUS....')])

  it.each([
    ['audio', 'rec_r1.weba', oldAudio],
    ['video', 'rec_r1.webm', oldVideo]
  ])('admits an old extensionless %s recording and stores it as %s', async (kind, stored, bytes) => {
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(bytes))
      .attach('media', bytes, 'rec_r1')
    expect(res.status).toBe(200)
    expect(fs.readFileSync(path.join(contentDir, GROUP, 'client-uploads', stored))).toEqual(bytes)
    expect(fs.existsSync(path.join(contentDir, GROUP, 'client-uploads', 'rec_r1'))).toBe(false)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })

  it('still refuses an extensionless file that is not a WebM stream', async () => {
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', md5(body))
      .attach('media', body, 'rec_r1')
    expect(res.status).toBe(400)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })

  it('the default parser caps a field size: a 65 KB field answers 413', async () => {
    const res = await request(appWith(limitedUpload(tmpDir)))
      .post(`/app/${GROUP}/client-media-upload`)
      .field('md5', 'x'.repeat(65 * 1024))
      .attach('media', body, 'a.jpg')
    expect(res.status).toBe(413)
  })
})
