/**
 * Finding 125 (owner 2026-11-25): POST /app/:group/media-upload refuses any file whose type is not on
 * the media allow-list, and a refused upload moves NOTHING -- not even the allowed files beside it --
 * and leaves no temp file behind.
 */
const mockMoved = []
const mockUnlinked = []
jest.mock('fs', () => {
  const actual = jest.requireActual('fs')
  return {
    ...actual,
    promises: {
      ...actual.promises,
      mkdir: async () => {},
      rename: async (from, to) => { mockMoved.push(to) },
      copyFile: async () => {},
      unlink: async (p) => { mockUnlinked.push(p) }
    }
  }
})

const handler = require('./group-media-upload.js')

async function upload (names) {
  let status = 200
  let body
  const res = { statusMessage: '', status (c) { status = c; return this }, type () { return this }, send (b) { body = b; return this } }
  await handler({ params: { group: 'group-a' }, files: names.map((n, i) => ({ originalname: n, path: `/tmp/up-${i}` })) }, res)
  return { status, body }
}

beforeEach(() => { mockMoved.length = 0; mockUnlinked.length = 0 })

test('ADMIT: an allowed photo and audio file are moved into the media folder', async () => {
  const r = await upload(['photo.jpg', 'voice.m4a'])
  expect(r.status).toBe(200)
  expect(mockMoved.map(p => p.split(String.fromCharCode(92)).join('/'))).toEqual([
    '/tangerine/client/content/groups/group-a/media/photo.jpg',
    '/tangerine/client/content/groups/group-a/media/voice.m4a'
  ])
})

test('refuses an svg, moves nothing, and deletes every temp file', async () => {
  const r = await upload(['photo.jpg', 'icon.svg'])
  expect(r.status).toBe(400)
  expect(String(r.body)).toMatch(/icon\.svg/)
  expect(mockMoved).toEqual([])
  expect(mockUnlinked).toEqual(['/tmp/up-0', '/tmp/up-1'])
})

test('refuses an html page', async () => {
  const r = await upload(['page.html'])
  expect(r.status).toBe(400)
  expect(mockMoved).toEqual([])
})
