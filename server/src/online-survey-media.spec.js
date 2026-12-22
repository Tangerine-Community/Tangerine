/**
 * Online-survey media is staged under `client-uploads/.survey-pending/<responseId>/` and moved into
 * `client-uploads/` only when `saveResponse` saves. Every refusal asserts the status, that nothing landed,
 * and that the multer temp dir is empty. Admit cases come first.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

const fs = require('fs')
const os = require('os')
const path = require('path')

const GROUP = 'group-sunrise'
const FORM = 'form-household-survey'
const UPLOAD_KEY = '329369df-4a3f-4030-8e81-07e52d421614'
const PROFILE_ID = 'user-profile-4f21c9-A1B2C3'

let surveys
const resetSurveys = () => {
  // Exactly the shape publishSurvey writes.
  surveys = [{ formId: FORM, published: true, updatedBy: 'user1', uploadKey: UPLOAD_KEY, locked: false }]
}
resetSurveys()
let groupDocs
const resetGroupDocs = () => {
  groupDocs = { [`${GROUP}/${PROFILE_ID}`]: { _id: PROFILE_ID, form: { id: 'user-profile' } } }
}
resetGroupDocs()
const posted = []

jest.mock('./db.js', () => function DB (name) {
  if (name === 'groups') {
    return {
      get: async (id) => {
        if (id === 'group-sunrise') return { _id: id, onlineSurveys: global.__mediaSurveys() }
        throw Object.assign(new Error('not_found'), { status: 404 })
      }
    }
  }
  return {
    get: async (id) => {
      const doc = global.__mediaGroupDocs()[`${name}/${id}`]
      if (doc) return doc
      throw Object.assign(new Error('missing'), { status: 404 })
    },
    post: async (doc) => { global.__mediaPosted().push(doc); return { ok: true, id: doc._id } }
  }
})
global.__mediaSurveys = () => surveys
global.__mediaGroupDocs = () => groupDocs
global.__mediaPosted = () => posted

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const onlineSurvey = require('./online-survey.js')
const surveyMedia = require('./routes/online-survey-media.js')
const bodyLimits = require('./security/body-limits.js')
const hasSurveyUploadKey = require('./middleware/has-online-survey-upload-key.js')
const { surveyMediaLimiter } = require('./middleware/rate-limit-auth.js')
const { createSurveyJWT } = require('./auth-utils')

const ROUTE = '/onlineSurvey/media/:groupId/:formId/:responseId/:inputName/:part'
const mount = (app, limiter) => {
  app.use(cookieParser())
  app.use(express.json())
  app.post(ROUTE, limiter, hasSurveyUploadKey, surveyMedia.check, surveyMedia.upload, surveyMedia.store)
  app.post('/onlineSurvey/saveResponse/:groupId/:formId', hasSurveyUploadKey, onlineSurvey.saveResponse)
  return app
}
const app = mount(express(), surveyMediaLimiter)

const FORM_HTML = `
<tangy-form id="${FORM}">
  <tangy-form-item id="item1">
    <template>
      <tangy-photo-capture name="photo" required></tangy-photo-capture>
      <tangy-audio-recording name="testaudio"></tangy-audio-recording>
      <tangy-video-capture name="clip"></tangy-video-capture>
      <tangy-input name="txt" label="Name"></tangy-input>
      <tangy-photo-capture name="twice"></tangy-photo-capture>
      <tangy-photo-capture name="twice"></tangy-photo-capture>
    </template>
  </tangy-form-item>
</tangy-form>`

const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.from('jpeg-body-bytes')])
const WEBM = Buffer.concat([Buffer.from([0x1A, 0x45, 0xDF, 0xA3]), Buffer.from('webm-body-bytes')])
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.from('mp4-body')])
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from('png')])
const TEXT = Buffer.from('#!/bin/sh\necho hi\n')

let root, tmpDir, uploadsDir, pendingRoot
const ORIGINAL_CAPS = { ...surveyMedia.config.caps }
const newId = () => require('crypto').randomUUID()

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-media-'))
  tmpDir = path.join(root, 'tmp-uploads')
  fs.mkdirSync(tmpDir)
  const formDir = path.join(root, 'releases/prod/online-survey-apps', GROUP, FORM, 'assets/form')
  fs.mkdirSync(formDir, { recursive: true })
  fs.writeFileSync(path.join(formDir, 'form.html'), FORM_HTML)
  uploadsDir = path.join(root, 'content/groups', GROUP, 'client-uploads')
  pendingRoot = path.join(uploadsDir, '.survey-pending')
  onlineSurvey.surveyMediaPaths.clientRoot = root
  surveyMedia.config.tmpDir = tmpDir
  Object.assign(surveyMedia.config.caps, ORIGINAL_CAPS)
  delete process.env.T_SURVEY_MEDIA_PENDING_MAX_MB
  posted.length = 0
  resetSurveys()
  resetGroupDocs()
})
afterEach(() => {
  jest.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

/** Every file under a directory, relative, sorted; [] when it does not exist. */
const tree = (dir) => {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { recursive: true })
    .filter(f => fs.statSync(path.join(dir, f)).isFile())
    .map(f => f.split(path.sep).join('/')).sort()
}

const media = ({ id, input = 'photo', part = 1, bytes = JPEG, filename = 'blob', headers = { formUploadToken: UPLOAD_KEY } }) => {
  let req = request(app).post(`/onlineSurvey/media/${GROUP}/${FORM}/${encodeURIComponent(id)}/${encodeURIComponent(input)}/${encodeURIComponent(part)}`)
  Object.entries(headers).forEach(([k, v]) => { req = req.set(k, v) })
  return req.attach('file', bytes, filename)
}

/** A refusal: the status, nothing written anywhere, nothing left in the temp dir. */
const expectRefused = async (res, status) => {
  expect(res.status).toBe(status)
  expect(tree(uploadsDir)).toEqual([])
  expect(tree(tmpDir)).toEqual([])
}

describe('admit', () => {
  it('stages a photo as <input>_<id>.jpg with the bytes it was sent', async () => {
    const id = newId()
    const res = await media({ id })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ file: `photo_${id}.jpg` })
    expect(fs.readFileSync(path.join(pendingRoot, id, `photo_${id}.jpg`)).equals(JPEG)).toBe(true)
    expect(tree(tmpDir)).toEqual([])
    // Staged, not yet published: nothing in client-uploads itself.
    expect(fs.readdirSync(uploadsDir)).toEqual(['.survey-pending'])
  })

  it('names part 2 of a WebM recording <input>_<id>_p2.weba', async () => {
    const id = newId()
    const res = await media({ id, input: 'testaudio', part: 2, bytes: WEBM })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ file: `testaudio_${id}_p2.weba` })
    expect(tree(pendingRoot)).toEqual([`${id}/testaudio_${id}_p2.weba`])
  })

  it('keeps a Safari MP4 recording as .m4a (audio) and .mp4 (video)', async () => {
    const id = newId()
    expect((await media({ id, input: 'testaudio', bytes: MP4 })).body).toEqual({ file: `testaudio_${id}.m4a` })
    expect((await media({ id, input: 'clip', bytes: MP4 })).body).toEqual({ file: `clip_${id}.mp4` })
    expect((await media({ id, input: 'clip', part: 2, bytes: WEBM })).body).toEqual({ file: `clip_${id}_p2.webm` })
    expect(tree(pendingRoot)).toEqual([`${id}/clip_${id}.mp4`, `${id}/clip_${id}_p2.webm`, `${id}/testaudio_${id}.m4a`].sort())
  })

  it('ignores the filename the client sends', async () => {
    const id = newId()
    const res = await media({ id, filename: '../../x.sh' })
    expect(res.status).toBe(200)
    expect(tree(root).filter(f => f.includes('x.sh'))).toEqual([])
    expect(tree(pendingRoot)).toEqual([`${id}/photo_${id}.jpg`])
  })
})

describe('the upload key and the survey login', () => {
  it('refuses no key, a wrong key and an unpublished survey', async () => {
    await expectRefused(await media({ id: newId(), headers: {} }), 401)
    await expectRefused(await media({ id: newId(), headers: { formUploadToken: 'wrong' } }), 401)
    surveys[0].published = false
    await expectRefused(await media({ id: newId() }), 401)
  })

  it('refuses a locked survey without a survey login and admits one with it', async () => {
    surveys[0].locked = true
    await expectRefused(await media({ id: newId() }), 401)
    const token = createSurveyJWT({ accessCode: 'A1B2C3', groupId: GROUP, userProfileId: PROFILE_ID })
    const other = createSurveyJWT({ accessCode: 'A1B2C3', groupId: 'group-eclipse', userProfileId: PROFILE_ID })
    await expectRefused(await media({ id: newId(), headers: { formUploadToken: UPLOAD_KEY, Authorization: `Bearer ${other}` } }), 401)
    const id = newId()
    const res = await media({ id, headers: { formUploadToken: UPLOAD_KEY, Authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    expect(tree(pendingRoot)).toEqual([`${id}/photo_${id}.jpg`])
  })
})

describe('parameters', () => {
  it.each(['../x', '_design', 'a b', 'response-1', 'abc'])('refuses responseId %j', async (id) => {
    await expectRefused(await media({ id }), 400)
  })

  it.each(['nothere', 'txt', 'twice', 'photo.x'])('refuses inputName %j', async (input) => {
    await expectRefused(await media({ id: newId(), input }), 400)
  })

  it.each(['0', '101', '1.5', 'x', '-1'])('refuses part %j', async (part) => {
    await expectRefused(await media({ id: newId(), part }), 400)
  })

  it('admits part 100, the last one', async () => {
    const id = newId()
    expect((await media({ id, part: 100 })).body).toEqual({ file: `photo_${id}_p100.jpg` })
  })
})

describe('conflicts', () => {
  it('refuses a response that is already saved', async () => {
    const id = newId()
    groupDocs[`${GROUP}/${id}`] = { _id: id, form: { id: FORM } }
    await expectRefused(await media({ id }), 409)
  })

  it('refuses a staged file that already exists and leaves its bytes untouched', async () => {
    const id = newId()
    expect((await media({ id })).status).toBe(200)
    const other = Buffer.concat([JPEG, Buffer.from('different')])
    const res = await media({ id, bytes: other })
    expect(res.status).toBe(409)
    expect(fs.readFileSync(path.join(pendingRoot, id, `photo_${id}.jpg`)).equals(JPEG)).toBe(true)
    expect(tree(tmpDir)).toEqual([])
  })
})

describe('content', () => {
  it.each([
    ['a PNG for a photo', 'photo', PNG],
    ['text for a photo', 'photo', TEXT],
    ['an MP4 for a photo', 'photo', MP4],
    ['a JPEG for audio', 'testaudio', JPEG],
    ['a JPEG for video', 'clip', JPEG]
  ])('refuses %s with 415', async (_, input, bytes) => {
    await expectRefused(await media({ id: newId(), input, bytes }), 415)
  })

  it('refuses a request with no file', async () => {
    const res = await request(app).post(`/onlineSurvey/media/${GROUP}/${FORM}/${newId()}/photo/1`)
      .set('formUploadToken', UPLOAD_KEY).field('x', 'y')
    await expectRefused(res, 400)
  })

  it('refuses two files', async () => {
    const res = await request(app).post(`/onlineSurvey/media/${GROUP}/${FORM}/${newId()}/photo/1`)
      .set('formUploadToken', UPLOAD_KEY).attach('file', JPEG, 'a').attach('file', JPEG, 'b')
    await expectRefused(res, 413)
  })
})

describe('size', () => {
  it('refuses a file over the cap while reading it (multer)', async () => {
    surveyMedia.config.caps.photo = 1000
    const big = Buffer.concat([JPEG, Buffer.alloc(3000)])
    await expectRefused(await media({ id: newId(), bytes: big }), 413)
  })

  it('refuses a Content-Length over the cap before reading the body', async () => {
    surveyMedia.config.caps.photo = 1000
    const spy = jest.spyOn(bodyLimits, 'limitedUpload')
    // A declared length over the cap is refused on the header alone. The body sent is small, because a
    // large unread body resets the loopback connection on the Windows host before the 413 is read.
    // supertest recomputes Content-Length, so a raw request declares it and sends only the start.
    const server = app.listen(0)
    const status = await new Promise((resolve, reject) => {
      const req = require('http').request({
        port: server.address().port,
        method: 'POST',
        path: `/onlineSurvey/media/${GROUP}/${FORM}/${newId()}/photo/1`,
        headers: { formUploadToken: UPLOAD_KEY, 'Content-Type': 'multipart/form-data; boundary=b', 'Content-Length': String(200 * 1024) }
      }, (res) => { resolve(res.statusCode); req.destroy() })
      req.on('error', reject)
      req.write('--b\r\n')
    })
    server.close()
    await expectRefused({ status }, 413)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('staging housekeeping', () => {
  it('refuses with 507 when the staged bytes for the group exceed the quota', async () => {
    fs.mkdirSync(path.join(pendingRoot, 'aaaaaaaa-0000'), { recursive: true })
    fs.writeFileSync(path.join(pendingRoot, 'aaaaaaaa-0000', 'photo_aaaaaaaa-0000.jpg'), Buffer.alloc(4096))
    process.env.T_SURVEY_MEDIA_PENDING_MAX_MB = String(2048 / (1024 * 1024))
    const before = tree(uploadsDir)
    const res = await media({ id: newId() })
    expect(res.status).toBe(507)
    expect(tree(uploadsDir)).toEqual(before)
    expect(tree(tmpDir)).toEqual([])
  })

  it('removes staged responses older than 24 hours and keeps fresh ones', async () => {
    const stale = path.join(pendingRoot, 'bbbbbbbb-0000')
    const fresh = path.join(pendingRoot, 'cccccccc-0000')
    fs.mkdirSync(stale, { recursive: true })
    fs.mkdirSync(fresh, { recursive: true })
    fs.writeFileSync(path.join(stale, 'f.jpg'), 'x')
    fs.writeFileSync(path.join(fresh, 'f.jpg'), 'x')
    const old = new Date(Date.now() - 25 * 3600 * 1000)
    fs.utimesSync(stale, old, old)
    const id = newId()
    expect((await media({ id })).status).toBe(200)
    expect(fs.existsSync(stale)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })
})

describe('rate limit', () => {
  it('answers 429 over the per-IP rate', async () => {
    const saved = process.env.T_SURVEY_MEDIA_RATE
    process.env.T_SURVEY_MEDIA_RATE = '2'
    let limiter
    jest.isolateModules(() => { limiter = require('./middleware/rate-limit-auth.js').surveyMediaLimiter })
    if (saved === undefined) delete process.env.T_SURVEY_MEDIA_RATE; else process.env.T_SURVEY_MEDIA_RATE = saved
    // The limiter exempts loopback (the server's own self-calls); present a remote address.
    const limited = express()
    limited.set('trust proxy', 'loopback')
    mount(limited, limiter)
    const send = (id) => request(limited).post(`/onlineSurvey/media/${GROUP}/${FORM}/${id}/photo/1`)
      .set('formUploadToken', UPLOAD_KEY).set('X-Forwarded-For', '203.0.113.7').attach('file', JPEG, 'blob')
    expect((await send(newId())).status).toBe(200)
    expect((await send(newId())).status).toBe(200)
    const before = tree(uploadsDir)
    const res = await send(newId())
    expect(res.status).toBe(429)
    expect(tree(uploadsDir)).toEqual(before)
    expect(tree(tmpDir)).toEqual([])
  })
})

describe('saveResponse publishes the staged files', () => {
  const save = (id) => request(app).post(`/onlineSurvey/saveResponse/${GROUP}/${FORM}`)
    .set('formUploadToken', UPLOAD_KEY)
    .send({ _id: id, collection: 'TangyFormResponse', form: { id: FORM }, items: [], complete: true })

  it('moves the staged files of its own response into client-uploads, and no other', async () => {
    const id = newId()
    const other = newId()
    expect((await media({ id })).status).toBe(200)
    expect((await media({ id, input: 'testaudio', part: 2, bytes: WEBM })).status).toBe(200)
    expect((await media({ id: other })).status).toBe(200)
    const res = await save(id)
    expect(res.status).toBe(200)
    expect(posted.map(d => d._id)).toEqual([id])
    expect(fs.readFileSync(path.join(uploadsDir, `photo_${id}.jpg`)).equals(JPEG)).toBe(true)
    expect(tree(uploadsDir)).toEqual([`.survey-pending/${other}/photo_${other}.jpg`, `photo_${id}.jpg`, `testaudio_${id}_p2.weba`].sort())
  })

  it('moves nothing when the save is refused', async () => {
    const id = newId()
    expect((await media({ id })).status).toBe(200)
    const before = tree(uploadsDir)
    const res = await request(app).post(`/onlineSurvey/saveResponse/${GROUP}/${FORM}`)
      .set('formUploadToken', UPLOAD_KEY).send({ _id: id, _rev: '1-a', form: { id: FORM } })
    expect(res.status).toBe(400)
    expect(tree(uploadsDir)).toEqual(before)
  })

  it('does not overwrite a file already in client-uploads, and still answers 200', async () => {
    const id = newId()
    expect((await media({ id })).status).toBe(200)
    fs.writeFileSync(path.join(uploadsDir, `photo_${id}.jpg`), 'original')
    const res = await save(id)
    expect(res.status).toBe(200)
    expect(fs.readFileSync(path.join(uploadsDir, `photo_${id}.jpg`), 'utf8')).toBe('original')
    expect(fs.existsSync(path.join(pendingRoot, id))).toBe(false)
  })
})
