// Collects a respondent's photo, video and audio files to upload (POST /onlineSurvey/media/...) before
// the response posts. Never cancel the media event: a cancelled TANGY_MEDIA_UPDATE makes
// tangy-photo-capture write the photo into the response as base64.

const MEDIA_TAGS = ['TANGY-PHOTO-CAPTURE', 'TANGY-VIDEO-CAPTURE', 'TANGY-AUDIO-RECORDING']

export interface SurveyMediaItem { inputName: string; part: number; tagName: string; blob: Blob }
export type SendResult = 'ok' | 'dropped' | 'fail'

const defaultRead = async (input: any): Promise<Blob> =>
  input.blob || input.audioBlob || (await fetch(input.value)).blob()

export class SurveyMedia {
  private files = new Map<string, SurveyMediaItem>()
  private accepted = new Set<string>()
  private reading = new Set<Promise<void>>()

  constructor(private form: any, private readBlob: (input: any) => Promise<Blob> = defaultRead) {
    form.addEventListener('TANGY_MEDIA_UPDATE', (event: any) => this.collect(event), true)
  }

  private collect(event: any) {
    const input = (event.detail && event.detail.value) || event.target
    if (!input || !MEDIA_TAGS.includes(input.tagName) || !input.value) return
    const part = Number(event.detail && event.detail.part) || 1
    const read = this.readBlob(input)
      .then(blob => { this.files.set(`${input.name}:${part}`, { inputName: input.name, part, tagName: input.tagName, blob }) })
      .catch(error => console.error(`Could not read the ${input.name} file`, error))
      .finally(() => this.reading.delete(read))
    this.reading.add(read)
  }

  // Recordings still running or stopping: a background audio session not finished, a video recording.
  pendingCount(): number {
    const sessions = Object.values(this.form._tangyAudioSessions || {}) as any[]
    const videos = [...(this.form.querySelectorAll('tangy-video-capture') || [])] as any[]
    return sessions.filter(s => !s.finished).length + videos.filter(v => v.recording).length + this.reading.size
  }

  async settled(timeoutMs = 30000): Promise<void> {
    const until = Date.now() + timeoutMs
    while (this.pendingCount() > 0 && Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    await Promise.all([...this.reading])
  }

  // Only files whose input still has an answer in the final response (a cleared photo is not sent).
  items(response: any): SurveyMediaItem[] {
    const answered = new Set<string>()
    for (const item of (response && response.items) || []) {
      for (const input of item.inputs || []) {
        if (input.value) answered.add(input.name)
      }
    }
    return [...this.files.values()].filter(file => answered.has(file.inputName))
  }

  // Sends each file not yet accepted, in order. Stops at the first failure so the respondent can retry;
  // a file the server refuses for size or type is dropped and reported, and the rest still go.
  async uploadAll(response: any, send: (item: SurveyMediaItem) => Promise<SendResult>): Promise<{ ok: boolean; dropped: string[] }> {
    const dropped: string[] = []
    for (const item of this.items(response)) {
      const key = `${item.inputName}:${item.part}`
      if (this.accepted.has(key)) continue
      const result = await send(item)
      if (result === 'fail') return { ok: false, dropped }
      if (result === 'dropped') dropped.push(item.inputName)
      this.accepted.add(key)
    }
    return { ok: true, dropped }
  }
}
