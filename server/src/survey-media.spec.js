// The online survey uploads media answers before posting the response (survey-media.ts): collect from TANGY_MEDIA_UPDATE,
// wait for a stopping recording, send each once, resend only unaccepted files on retry. Pure TypeScript, so jest reads it directly.
const { SurveyMedia } = require('../../online-survey-app/src/app/tangy-forms/survey-media')

const blobOf = (text, type) => new Blob([text], { type })
const input = (tagName, name, extra = {}) => ({ tagName, name, value: `blob:x/${name}`, ...extra })

function makeForm() {
  const form = new EventTarget()
  form._tangyAudioSessions = {}
  form.querySelectorAll = () => form._videos || []
  return form
}
const update = (form, el, part) => {
  const event = new CustomEvent('TANGY_MEDIA_UPDATE', { cancelable: true, detail: { value: el, ...(part ? { part } : {}) } })
  form.dispatchEvent(event)
  return event
}
const response = (...inputs) => ({ _id: 'r1', items: [{ inputs }] })
const read = async (el) => el.blob || el.audioBlob || blobOf('video', 'video/webm')

test('collects photo, video and audio answers, each audio part on its own', async () => {
  const form = makeForm()
  const media = new SurveyMedia(form, read)
  update(form, input('TANGY-PHOTO-CAPTURE', 'photo', { blob: blobOf('jpg', 'image/jpeg') }))
  update(form, input('TANGY-VIDEO-CAPTURE', 'video'))
  update(form, input('TANGY-AUDIO-RECORDING', 'bg', { audioBlob: blobOf('p1', 'audio/webm') }), 1)
  update(form, input('TANGY-AUDIO-RECORDING', 'bg', { audioBlob: blobOf('p2', 'audio/webm') }), 2)
  update(form, input('TANGY-INPUT', 'text'))
  await media.settled(1000)
  const r = response({ name: 'photo', value: 'blob:x/photo' }, { name: 'video', value: 'blob:x/video' }, { name: 'bg', value: 'blob:x/bg' })
  expect(media.items(r).map(i => `${i.inputName}:${i.part}`).sort()).toEqual(['bg:1', 'bg:2', 'photo:1', 'video:1'])
})

test('the media event is not cancelled, so a photo is never turned into base64', () => {
  const form = makeForm()
  new SurveyMedia(form, read)
  const event = update(form, input('TANGY-PHOTO-CAPTURE', 'photo', { blob: blobOf('jpg', 'image/jpeg') }))
  expect(event.defaultPrevented).toBe(false)
})

test('a photo cleared before submit is not sent', async () => {
  const form = makeForm()
  const media = new SurveyMedia(form, read)
  update(form, input('TANGY-PHOTO-CAPTURE', 'photo', { blob: blobOf('jpg', 'image/jpeg') }))
  await media.settled(1000)
  expect(media.items(response({ name: 'photo', value: null }))).toEqual([])
})

test('settled waits for a background recording that is still stopping', async () => {
  const form = makeForm()
  const media = new SurveyMedia(form, read)
  const session = { finished: false }
  form._tangyAudioSessions.bg = session
  expect(media.pendingCount()).toBe(1)
  let done = false
  const waiting = media.settled(3000).then(() => { done = true })
  await new Promise(r => setTimeout(r, 200))
  expect(done).toBe(false)
  session.finished = true
  update(form, input('TANGY-AUDIO-RECORDING', 'bg', { audioBlob: blobOf('p1', 'audio/webm') }), 1)
  await waiting
  expect(done).toBe(true)
})

test('settled waits for a video that is still recording', async () => {
  const form = makeForm()
  const media = new SurveyMedia(form, read)
  const video = input('TANGY-VIDEO-CAPTURE', 'video', { recording: true })
  form._videos = [video]
  expect(media.pendingCount()).toBe(1)
  video.recording = false
  expect(media.pendingCount()).toBe(0)
})

test('upload stops at the first failure and a retry sends only the rest', async () => {
  const form = makeForm()
  const media = new SurveyMedia(form, read)
  update(form, input('TANGY-PHOTO-CAPTURE', 'a', { blob: blobOf('a', 'image/jpeg') }))
  update(form, input('TANGY-PHOTO-CAPTURE', 'b', { blob: blobOf('b', 'image/jpeg') }))
  update(form, input('TANGY-PHOTO-CAPTURE', 'c', { blob: blobOf('c', 'image/jpeg') }))
  await media.settled(1000)
  const r = response({ name: 'a', value: 'x' }, { name: 'b', value: 'x' }, { name: 'c', value: 'x' })
  const sent = []
  let failB = true
  const send = async (item) => { sent.push(item.inputName); if (item.inputName === 'b' && failB) return 'fail'; return 'ok' }
  expect((await media.uploadAll(r, send)).ok).toBe(false)
  expect(sent).toEqual(['a', 'b'])
  failB = false
  sent.length = 0
  expect((await media.uploadAll(r, send)).ok).toBe(true)
  expect(sent).toEqual(['b', 'c'])
})

test('a file the server refuses as too large or wrong is dropped and reported, the rest still go', async () => {
  const form = makeForm()
  const media = new SurveyMedia(form, read)
  update(form, input('TANGY-VIDEO-CAPTURE', 'video'))
  update(form, input('TANGY-PHOTO-CAPTURE', 'photo', { blob: blobOf('jpg', 'image/jpeg') }))
  await media.settled(1000)
  const r = response({ name: 'video', value: 'x' }, { name: 'photo', value: 'x' })
  const result = await media.uploadAll(r, async (item) => item.inputName === 'video' ? 'dropped' : 'ok')
  expect(result).toEqual({ ok: true, dropped: ['video'] })
})

// The "could not be submitted" message and Retry upload sit at the very top of the survey, above the
// form, and a failed submit scrolls up to them: the respondent pressed Submit at the bottom of the form.
test('the submit-failure message and Retry upload are above the form, and a failure scrolls to them', () => {
  const fs = require('fs')
  const path = require('path')
  const dir = path.join(__dirname, '../../online-survey-app/src/app/tangy-forms/tangy-forms-player')
  const html = fs.readFileSync(path.join(dir, 'tangy-forms-player.component.html'), 'utf8')
  expect(html.indexOf('upload-status')).toBeGreaterThan(-1)
  expect(html.indexOf('retry-upload')).toBeLessThan(html.indexOf('#container'))
  expect(html.indexOf('upload-status')).toBeLessThan(html.indexOf('#container'))
  const ts = fs.readFileSync(path.join(dir, 'tangy-forms-player.component.ts'), 'utf8')
  const failure = ts.slice(ts.indexOf("_TRANSLATE('Form could not be submitted. Please retry')"))
  expect(failure.slice(0, 200)).toMatch(/window\.scrollTo\(0, 0\)/)
})

// A failed submit is loud: a modal alert dialog over the form, not a line of text the respondent can miss.
test('a failed submit opens a modal alert dialog with Retry upload', () => {
  const fs = require('fs')
  const path = require('path')
  const html = fs.readFileSync(path.join(__dirname, '../../online-survey-app/src/app/tangy-forms/tangy-forms-player/tangy-forms-player.component.html'), 'utf8')
  const dialog = html.slice(html.indexOf('role="alertdialog"'))
  expect(html).toMatch(/\*ngIf="canRetry"[^<]*>\s*<div[^>]*role="alertdialog"/)
  expect(dialog).toMatch(/aria-modal="true"/)
  expect(dialog).toMatch(/retry-upload/)
  // The icon is inline SVG: a font ligature shows the raw word "cloud_off" wherever the icon font has not loaded.
  expect(dialog).not.toMatch(/material-icons/)
  expect(dialog).toMatch(/<svg/)
})
