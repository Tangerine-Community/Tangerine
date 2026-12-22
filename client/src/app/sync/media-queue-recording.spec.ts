import PouchDB from 'pouchdb'
import { MediaQueueService } from './media-queue.service'
import { mediaBaseName, recordingExtension } from './media-filename'

/**
 * Audio is saved in 5-second pieces while it records: a recording file is never handed to sync,
 * the whole file replaces its pieces at the end, and crash leftovers are joined on the next sync.
 */
describe('MediaQueueService — audio saved in pieces while it records', () => {
  let db: any
  beforeEach(() => { db = new PouchDB('media-pieces-' + Date.now() + '-' + Math.random().toString(36).slice(2)) })
  afterEach(async () => { await db.destroy() })

  function queue (): any {
    const svc: any = Object.create(MediaQueueService.prototype)
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ groupId: 'g1' }) }
    svc.db = db
    svc.dbGroupId = 'g1'
    svc.recording = new Set<string>()
    svc.partWrites = new Map<string, Promise<void>>()
    return svc
  }

  async function text (blob: Blob) { return await blob.text() }

  it('a file still recording is not listed for sync', async () => {
    const svc = queue()
    await svc.appendPart('audio1_r1.weba', 0, new Blob(['a'], { type: 'audio/webm' }), 'r1')
    await svc.appendPart('audio1_r1.weba', 1, new Blob(['b'], { type: 'audio/webm' }), 'r1')
    expect((await svc.list()).map(f => f.id)).toEqual([])
    expect(await svc.count()).toBe(0)
  })

  it('ADMIT: the finished recording replaces its pieces and is listed once', async () => {
    const svc = queue()
    await svc.appendPart('audio1_r1.weba', 0, new Blob(['a'], { type: 'audio/webm' }), 'r1')
    await svc.enqueue('audio1_r1.weba', new Blob(['ab'], { type: 'audio/webm' }), 'r1')
    await svc.finishRecording('audio1_r1.weba')
    expect((await svc.list()).map(f => f.id)).toEqual(['audio1_r1.weba'])
    expect(await text(await svc.getBlob('audio1_r1.weba'))).toBe('ab')
  })

  it('pieces left by a crash are joined in order into the file', async () => {
    await queue().appendPart('audio1_r1.weba', 0, new Blob(['first-'], { type: 'audio/webm' }), 'r1')
    await queue().appendPart('audio1_r1.weba', 1, new Blob(['second-'], { type: 'audio/webm' }), 'r1')
    await queue().appendPart('audio1_r1.weba', 2, new Blob(['third'], { type: 'audio/webm' }), 'r1')
    // The app restarts: a new service knows of no recording in progress.
    const afterRestart = queue()
    const listed = await afterRestart.list()
    expect(listed.map(f => f.id)).toEqual(['audio1_r1.weba'])
    expect(listed[0].type).toBe('audio/webm')
    expect(await text(await afterRestart.getBlob('audio1_r1.weba'))).toBe('first-second-third')
  })

  it('a new recording of the same file starts again from its first piece', async () => {
    const svc = queue()
    await svc.appendPart('audio1_r1.weba', 0, new Blob(['old-'], { type: 'audio/webm' }), 'r1')
    await svc.appendPart('audio1_r1.weba', 1, new Blob(['old'], { type: 'audio/webm' }), 'r1')
    await svc.appendPart('audio1_r1.weba', 0, new Blob(['new'], { type: 'audio/webm' }), 'r1')
    const afterRestart = queue()
    await afterRestart.list()
    expect(await text(await afterRestart.getBlob('audio1_r1.weba'))).toBe('new')
  })

  it('pieces that arrive together are stored in order', async () => {
    const svc = queue()
    await Promise.all([0, 1, 2, 3].map(i => svc.appendPart('audio1_r1.weba', i, new Blob([String(i)], { type: 'audio/webm' }), 'r1')))
    await queue().list()
    expect(await text(await queue().getBlob('audio1_r1.weba'))).toBe('0123')
  })

  it('video pieces left by a crash are joined into a video file', async () => {
    await queue().appendPart('video1_r1.webm', 0, new Blob(['v0-'], { type: 'video/webm' }), 'r1')
    await queue().appendPart('video1_r1.webm', 1, new Blob(['v1'], { type: 'video/webm' }), 'r1')
    const afterRestart = queue()
    const listed = await afterRestart.list()
    expect(listed.map(f => f.type)).toEqual(['video/webm'])
    expect(await text(await afterRestart.getBlob('video1_r1.webm'))).toBe('v0-v1')
  })

  it('an APK file reference is not listed while its file is recording', async () => {
    const svc = queue()
    svc.startRecording('audio1_r1.weba')
    await svc.enqueueFileRef('audio1_r1.weba', '/media/audio1_r1.weba', 'audio/webm', 'r1')
    expect((await svc.list()).map(f => f.id)).toEqual([])
    await svc.finishRecording('audio1_r1.weba')
    expect((await svc.list()).map(f => f.id)).toEqual(['audio1_r1.weba'])
  })
})

describe('media file names for recordings', () => {
  it('a recording is <name>_<responseId>; audio is .weba and video .webm', () => {
    expect(mediaBaseName('audio1', 'r1') + recordingExtension('TANGY-AUDIO-RECORDING')).toBe('audio1_r1.weba')
    expect(mediaBaseName('video1', 'r1') + recordingExtension('TANGY-VIDEO-CAPTURE')).toBe('video1_r1.webm')
  })

  it('part 1 of a background recording keeps the plain name; a resumed part adds _p<n>', () => {
    expect(mediaBaseName('bg1', 'r1', 1)).toBe('bg1_r1')
    expect(mediaBaseName('bg1', 'r1', 2)).toBe('bg1_r1_p2')
    expect(mediaBaseName('bg1', 'r1', 3)).toBe('bg1_r1_p3')
  })
})
