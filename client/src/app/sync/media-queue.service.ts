import {Injectable} from "@angular/core";
import PouchDB from 'pouchdb';
import {AppConfigService} from "../shared/_services/app-config.service";

/**
 * Local-only media queue for PWA capture/sync: blobs are staged as PouchDB attachments in a per-group
 * database that is never replicated. List/count without {attachments:true}; sync streams one file at a time.
 */
@Injectable({
  providedIn: 'root'
})
export class MediaQueueService {

  constructor(
    private appConfigService: AppConfigService,
  ) {}

  private db: any
  private dbGroupId: string
  // Files still recording in this app session: sync must not take them yet.
  private recording = new Set<string>()
  // One write chain per recording, so pieces are stored in the order they arrive.
  private partWrites = new Map<string, Promise<void>>()

  private static readonly PART_PREFIX = 'partial:'

  /** Lazily open (and memoise) the per-group local-only queue database. */
  private async getDb(): Promise<any> {
    const appConfig = await this.appConfigService.getAppConfig()
    const groupId = appConfig.groupId
    if (!this.db || this.dbGroupId !== groupId) {
      this.db = new PouchDB('media-queue-' + groupId)
      this.dbGroupId = groupId
    }
    return this.db
  }

  /**
   * Stage a captured blob for upload. The doc _id IS the upload filename
   * (e.g. `myInput_<responseId>.mp4`) so it matches the APK/server contract exactly.
   */
  async enqueue(filename: string, blob: Blob, responseId?: string): Promise<void> {
    const db = await this.getDb()
    let rev: string | undefined
    try {
      const existing = await db.get(filename)
      rev = existing._rev
    } catch (e) {
      // not present yet - first capture for this filename
    }
    await db.put({
      _id: filename,
      _rev: rev,
      type: blob.type,
      responseId: responseId || null,
      createdAt: new Date().toISOString(),
      _attachments: {
        file: {
          content_type: blob.type || 'application/octet-stream',
          data: blob
        }
      }
    })
  }

  /**
   * Stage a reference (metadata only) to an APK file already on disk; Android scoped storage forbids
   * listing the directory, so sync reads this index and opens each file by name.
   */
  async enqueueFileRef(filename: string, fsPath: string, type?: string, responseId?: string): Promise<void> {
    const db = await this.getDb()
    let rev: string | undefined
    try {
      const existing = await db.get(filename)
      rev = existing._rev
    } catch (e) {
      // not present yet - first capture for this filename
    }
    await db.put({
      _id: filename,
      _rev: rev,
      kind: 'fileref',
      fsPath,
      type: type || null,
      responseId: responseId || null,
      createdAt: new Date().toISOString()
    })
  }

  /** Marks a file as recording: list() leaves it out until finishRecording(). */
  startRecording(filename: string): void {
    this.recording.add(filename)
  }

  /**
   * PWA: store one piece of a recording as it arrives (a crash then loses at most that piece).
   * Piece 0 starts the file again. Pieces live in a `partial:<filename>` doc, one attachment each.
   */
  appendPart(filename: string, index: number, blob: Blob, responseId?: string): Promise<void> {
    this.startRecording(filename)
    const previous = this.partWrites.get(filename) || Promise.resolve()
    const write = previous.catch(() => undefined).then(async () => {
      const db = await this.getDb()
      const docId = MediaQueueService.PART_PREFIX + filename
      let doc: any
      try {
        doc = await db.get(docId)
      } catch (e) {
        doc = null
      }
      if (doc && index === 0) {
        await db.remove(doc)
        doc = null
      }
      if (!doc) {
        const created = await db.put({ _id: docId, type: blob.type || 'audio/webm', responseId: responseId || null, createdAt: new Date().toISOString() })
        doc = { _rev: created.rev }
      }
      await db.putAttachment(docId, 'p' + String(index).padStart(6, '0'), doc._rev, blob, blob.type || 'audio/webm')
    })
    this.partWrites.set(filename, write)
    return write
  }

  /** The recording ended and its whole file is queued: drop its pieces and let sync take it. */
  async finishRecording(filename: string): Promise<void> {
    await (this.partWrites.get(filename) || Promise.resolve()).catch(() => undefined)
    this.partWrites.delete(filename)
    this.recording.delete(filename)
    await this.removePieces(filename)
  }

  private async removePieces(filename: string): Promise<void> {
    const db = await this.getDb()
    try {
      await db.remove(await db.get(MediaQueueService.PART_PREFIX + filename))
    } catch (e) {
      if (e && e.status !== 404) throw e
    }
  }

  /**
   * Pieces with no recording running belong to a recording that never finished (crash, app
   * killed): join them in order into the file, so it uploads like any other.
   */
  private async recoverPieces(db: any): Promise<void> {
    const prefix = MediaQueueService.PART_PREFIX
    const result = await db.allDocs({ startkey: prefix, endkey: prefix + '￰', include_docs: true })
    for (const row of result.rows) {
      const filename = row.id.slice(prefix.length)
      if (this.recording.has(filename)) continue
      let queued = false
      try {
        await db.get(filename)
        queued = true
      } catch (e) {
        if (e && e.status !== 404) throw e
      }
      if (!queued) {
        const names = Object.keys(row.doc._attachments || {}).sort()
        const pieces = []
        for (const name of names) pieces.push(await db.getAttachment(row.id, name))
        if (pieces.length) await this.enqueue(filename, new Blob(pieces, { type: row.doc.type || 'audio/webm' }), row.doc.responseId)
      }
      await this.removePieces(filename)
    }
  }

  /**
   * List pending files (metadata only). APK file refs have `kind` 'fileref' and `fsPath`; PWA blobs load via getBlob().
   * Files still recording are left out.
   */
  async list(): Promise<Array<{id: string, type: string, kind?: string, fsPath?: string}>> {
    const db = await this.getDb()
    await this.recoverPieces(db)
    const result = await db.allDocs({include_docs: true})
    return result.rows
      .filter(row => !!row.doc && !row.id.startsWith('_design') && !row.id.startsWith(MediaQueueService.PART_PREFIX))
      .filter(row => !this.recording.has(row.id))
      .map(row => ({id: row.id, type: row.doc.type, kind: row.doc.kind, fsPath: row.doc.fsPath}))
  }

  /**
   * Number of files waiting to upload, from the same allDocs() query as list(); db.info().doc_count can read stale/0.
   */
  async count(): Promise<number> {
    return (await this.list()).length
  }

  /** Pull a single staged file's bytes out on demand (one at a time). */
  async getBlob(id: string): Promise<Blob> {
    const db = await this.getDb()
    return await db.getAttachment(id, 'file')
  }

  /** Remove a staged file after a successful upload, reclaiming IndexedDB space. */
  async remove(id: string): Promise<void> {
    const db = await this.getDb()
    const doc = await db.get(id)
    await db.remove(doc)
  }
}
