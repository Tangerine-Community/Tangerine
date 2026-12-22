import {Injectable} from "@angular/core";
import {HttpClient, HttpErrorResponse, HttpEventType, HttpHeaders} from "@angular/common/http";
import {DeviceService} from "../device/services/device.service";
import {AppConfigService} from "../shared/_services/app-config.service";
import {Subject, Subscription, throwError} from "rxjs";
import {ReplicationStatus} from "./classes/replication-status.class";
import {UserDatabase} from "../shared/_classes/user-database.class";
import {_TRANSLATE} from "../shared/translation-marker";
import {catchError, finalize} from "rxjs/operators";
import * as SparkMD5 from 'spark-md5';
import {AppConfig} from "../shared/_classes/app-config.class";
import {MediaQueueService} from "./media-queue.service";
import {ImprovedCredentialService} from "./improved-credential.service";

declare const cordova: any;

@Injectable({
  providedIn: 'root'
})
export class SyncMediaService {

  constructor(
    private http: HttpClient,
    private deviceService: DeviceService,
    private appConfigService: AppConfigService,
    private mediaQueueService: MediaQueueService,
    private improvedCredentialService: ImprovedCredentialService,
  ) {
    this.window = window;
  }

  window: any;
  syncMessage: any = {};
  public readonly syncMessage$: Subject<any> = new Subject();
  public readonly onCancelled$: Subject<any> = new Subject();
  replicationStatus: ReplicationStatus
  syncMediaServiceStartTime: string
  syncMediaServiceEndTime: string
  mediaFilesDir: string = 'Documents/Tangerine/media/'
  mediaFilesDirEntry: any
  uploadProgress: any = {};
  uploadSub: Subscription;
  statusMessage: string;
  private lastEntry: boolean;
  mediaFilesToSync:boolean = false;
  /** Files the server refused this sync, with its reason. Sent on every progress message so a later
   *  successful upload cannot hide them. */
  failedUploads: Array<{fileName: string, error: string}> = [];
  appConfig:AppConfig
  
  async sync(): Promise<any> {
    this.mediaFilesToSync = false
    this.failedUploads = []

    this.appConfig = await this.appConfigService.getAppConfig()

    if (!window['isCordovaApp']) {
      // PWA: there is no device media directory; drain the local-only media queue instead.
      await this.syncPwaMediaQueue()
      return
    }

    this.syncMediaServiceStartTime = new Date().toISOString()

    // Never list the media folder: Android scoped storage throws SECURITY_ERR on readEntries().
    // Read the per-group media queue and open each known file by name via getFile().
    let groupDir: any
    try {
      groupDir = await this.getGroupMediaDirEntry(true)
    } catch (e) {
      console.warn("No media directory to sync: " + JSON.stringify(e))
      return
    }

    const refs = await this.mediaQueueService.list()
    if (refs.length > 0) {
      this.mediaFilesToSync = true
    }

    const total = refs.length
    let remaining = total
    this.emitFilesRemaining(remaining, total)

    for (let i = 0; i < refs.length; i++) {
      this.lastEntry = (i + 1) === refs.length
      const fileName = refs[i].id
      console.log("processing file: " + fileName)
      this.statusMessage = _TRANSLATE("Uploading file: ") + fileName + "; " + (i + 1) + _TRANSLATE(" of ") + refs.length + _TRANSLATE(" to upload")

      // Open the specific file by name (allowed under scoped storage). A missing file
      // means it was already uploaded/removed - drop the stale queue entry and continue.
      let fileEntry: any
      try {
        fileEntry = await new Promise((resolve, reject) =>
          groupDir.getFile(fileName, {create: false}, resolve, reject))
      } catch (e) {
        console.log(`Queued media file not on disk, dropping ref: ${fileName} (${JSON.stringify(e)})`)
        await this.mediaQueueService.remove(fileName)
        remaining--
        this.emitFilesRemaining(remaining, total)
        continue
      }

      const file: File = await new Promise(resolve => {
        (fileEntry as FileEntry).file(resolve)
      });

      const md5 = await this.computeChecksumMd5(file)
      console.log("md5: " + md5)

      try {
        await this.uploadFile(file, this.appConfig, md5)
        // Drop the queue entry first so a later disk-delete failure can't cause a re-upload.
        await this.mediaQueueService.remove(fileName)
        try {
          await new Promise((resolve, reject) => {
            (fileEntry as FileEntry).remove(() => resolve(undefined), (err) => reject(err));
          });
        } catch (rmErr) {
          console.log(`Uploaded but failed to delete ${fileName}: ${JSON.stringify(rmErr)}`)
        }
        // Decrement only on success so a failed file stays counted as pending.
        remaining--
        this.emitFilesRemaining(remaining, total)
      } catch (e) {
        this.recordFailure(fileName, e)
        // Shown, not just logged: the file stays queued and still counts as remaining.
        this.emitFilesRemaining(remaining, total)
      }
      console.log("statusMessage: " + this.statusMessage)
    }
    this.emitFailureSummary(remaining, total)
  }

  /** Emit a live "files remaining" update so the sync page can show the exact
   *  pending count as the queue drains (never goes negative on the consumer side). */
  private emitFilesRemaining(remaining: number, total: number) {
    this.syncMessage$.next({ message: this.statusMessage, filesRemaining: remaining, filesTotal: total, failed: [...this.failedUploads] })
  }

  /** The server sends a refusal as plain text, which HttpErrorResponse puts in .error. */
  private recordFailure(fileName: string, e: any) {
    console.log(e)
    const reason = typeof e?.error === 'string' && e.error ? e.error
      : (e?.error?.error || e?.error?.message || e?.message || _TRANSLATE("ERROR: Upload failed"))
    this.failedUploads.push({ fileName, error: String(reason) })
    this.statusMessage = _TRANSLATE("ERROR: Upload failed") + " : " + reason
  }

  /** A file uploaded after a refused one sets "Upload complete"; do not end the sync on that. */
  private emitFailureSummary(remaining: number, total: number) {
    if (this.failedUploads.length === 0) return
    this.statusMessage = _TRANSLATE("ERROR: Upload failed")
    this.emitFilesRemaining(remaining, total)
  }

  /**
   * Resolve the current group's Documents/Tangerine/media/<groupId>/ DirectoryEntry via getDirectory().
   * Use getFile() by name on it; never readEntries(), which throws SECURITY_ERR on Android.
   */
  private async getGroupMediaDirEntry(create: boolean): Promise<any> {
    const appConfig = await this.appConfigService.getAppConfig()
    const groupId = appConfig.groupId
    return new Promise((resolve, reject) => {
      this.window.resolveLocalFileSystemURL(cordova.file.externalRootDirectory, (rootEntry: any) => {
        // Log WHICH step fails so a residual SECURITY_ERR (code 2) can be pinpointed.
        const getDir = (parent: any, name: string): Promise<any> =>
          new Promise((res, rej) => parent.getDirectory(name, {create}, res, (err: any) => {
            console.log(`getGroupMediaDirEntry: getDirectory("${name}", {create:${create}}) failed: ` + JSON.stringify(err))
            rej(err)
          }))
        getDir(rootEntry, 'Documents')
          .then(d => getDir(d, 'Tangerine'))
          .then(d => getDir(d, 'media'))
          .then(d => getDir(d, groupId))
          .then(resolve)
          .catch(reject)
      }, (err: any) => {
        console.log('getGroupMediaDirEntry: resolveLocalFileSystemURL(externalRootDirectory) failed: ' + JSON.stringify(err))
        reject(err)
      })
    })
  }

  /**
   * PWA media sync: drains the local media queue one file at a time (getBlob, upload, remove),
   * emitting the same syncMessage$ progress events as the APK path.
   */
  private async syncPwaMediaQueue(): Promise<void> {
    const pending = await this.mediaQueueService.list()
    if (pending.length > 0) {
      this.mediaFilesToSync = true
    }
    const total = pending.length
    let remaining = total
    this.emitFilesRemaining(remaining, total)
    for (let i = 0; i < pending.length; i++) {
      this.lastEntry = (i + 1) === pending.length
      const {id} = pending[i]
      this.statusMessage = _TRANSLATE("Uploading file: ") + id + "; " + (i + 1) + _TRANSLATE(" of ") + pending.length + _TRANSLATE(" to upload")
      try {
        const blob = await this.mediaQueueService.getBlob(id)
        const file = new File([blob], id, {type: blob.type || 'application/octet-stream'})
        const md5 = await this.computeChecksumMd5(file)
        await this.uploadFile(file, this.appConfig, md5)
        // Only remove once the server has accepted the upload.
        await this.mediaQueueService.remove(id)
        // Decrement only on success so a failed file stays counted as pending.
        remaining--
        this.emitFilesRemaining(remaining, total)
      } catch (e) {
        this.recordFailure(id, e)
        // Shown, not just logged: the file stays queued and still counts as remaining.
        this.emitFilesRemaining(remaining, total)
      }
    }
    this.emitFailureSummary(remaining, total)
  }

  /**
   * Count queued media files for the current group without uploading anything. Reads the media
   * queue on both platforms; never the directory (SECURITY_ERR under Android scoped storage).
   */
  async countPendingMediaFiles(): Promise<number> {
    // - NO CATCH. An unreadable queue is not an empty one: this count gates the records-DB destroy in
    // reOnboardUser and the blocked-user wipe, and a 0 here would let them delete unsent media.
    return await this.mediaQueueService.count();
  }

  private handleError(error: HttpErrorResponse) {
    if (error.status === 0) {
      // A client-side or network error occurred. Handle it accordingly.
      console.error('An error occurred:', error.error);
    } else {
      // The backend returned an unsuccessful response code.
      // The response body may contain clues as to what went wrong.
      console.error(
        `Backend returned code ${error.status}, body was: `, error.error);
    }
    // Return an observable with a user-facing error message.
    return throwError(() => new Error('Something bad happened; please try again later.'));
  }

  async uploadFile(file: File, appConfig: AppConfig, md5: string): Promise<any> {
    return new Promise((resolve, reject) => {
      let deleteFile = true
      let reader = this.getFileReader();
      reader.onloadend = async (e) => {
        // Create a blob based on the FileReader "result", which we asked to be retrieved as an ArrayBuffer
        const blob = new Blob([new Uint8Array(<ArrayBuffer>e.target.result)], {type: file.type});
        const fileName = file.name
        const formData = new FormData();
        formData.append('media', blob, fileName);
        formData.append('md5', md5);
        // /app/:group/media-upload
        const url = `${appConfig.serverUrl}app/${appConfig.groupId}/client-media-upload`
        let headers;
        if (appConfig.syncProtocol === '2') {
          // get token
          const device = await this.deviceService.getDevice()
          // formData.append('deviceId', device._id);
          // formData.append('deviceToken', device.token);
          // formData.append('groupId', appConfig.groupId);
          headers = new HttpHeaders({
            'deviceId': device._id,
            'deviceToken': device.token,
            'groupId': appConfig.groupId
          })
        } else {
          headers = await this.improvedCredentialService.uploadHeaders(appConfig)
        }
        const upload$ = await this.http.post(url, formData, {
          headers: headers,
          reportProgress: true,
          observe: 'events'
        })
          .pipe(
            // catchError(this.handleError()), // then handle the error
            finalize(() => {
              if (deleteFile) {
                // this.deleteFile(file)
                console.log("deleting file: " + file.name)
                resolve(this.statusMessage)
              }
              this.reset()
            })
          );

        this.uploadSub = upload$.subscribe(event => {
          if (event.type == HttpEventType.UploadProgress) {
            const progress = Math.round(100 * (event.loaded / event.total));
            if (this.lastEntry && progress === 100) {
              this.statusMessage = _TRANSLATE("Upload complete")
            }
            this.uploadProgress = {
              progress: progress,
              message: this.statusMessage
            }
            this.syncMessage$.next(this.uploadProgress)
          }
        }, error => {
          deleteFile = false
          console.log('Error', error)
          this.statusMessage = _TRANSLATE("ERROR: Upload failed")
          this.uploadProgress = {
            progress: null,
            message: this.statusMessage
          }
          this.syncMessage$.next(this.uploadProgress)
          reject(error)
        }, () => {
          console.log('Completed')
          this.statusMessage = _TRANSLATE("Upload complete")
          resolve(this.statusMessage)
        });
      };
      // Read the file as an ArrayBuffer
      reader.readAsArrayBuffer(file);
    })
  }

  /**
   * Credit: https://dev.to/qortex/compute-md5-checksum-for-a-file-in-typescript-59a4
   * @param file
   */
  computeChecksumMd5(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunkSize = 2097152; // Read in chunks of 2MB
      const spark = new SparkMD5.ArrayBuffer();
      const fileReader = this.getFileReader();

      let cursor = 0; // current cursor in file

      fileReader.onerror = function (): void {
        reject('MD5 computation failed - error reading the file');
      };

      // read chunk starting at `cursor` into memory
      function processChunk(chunk_start: number): void {
        const chunk_end = Math.min(file.size, chunk_start + chunkSize);
        fileReader.readAsArrayBuffer(file.slice(chunk_start, chunk_end));
      }

      // when it's available in memory, process it
      fileReader.onload = function (e: any): void {
        spark.append(e.target.result); // Accumulate chunk to md5 computation
        cursor += chunkSize; // Move past this chunk

        if (cursor < file.size) {
          // Enqueue next chunk to be accumulated
          processChunk(cursor);
        } else {
          // Last chunk processed; resolve with the hex md5.
          // resolve(btoa(spark.end(true)));
          resolve(spark.end());

          // If you prefer the hexdigest form (looking like
          // '7cf530335b8547945f1a48880bc421b2'), replace the above line with:
          // resolve(spark.end());
        }
      };

      processChunk(0);
    });
  }

  getFileReader(): FileReader {
    const fileReader = new FileReader();
    const zoneOriginalInstance = (fileReader as any)["__zone_symbol__originalInstance"];
    return zoneOriginalInstance || fileReader;
  }

  cancelUpload() {
    this.uploadSub.unsubscribe();
    this.reset();
  }

  reset() {
    this.uploadProgress = null;
    this.uploadSub = null;
  }

  onErrorGetDir(e) {
    console.log("Error: " + e)
    let errorMessage
    if (e && e.code && e.code === 1) {
      errorMessage = "File or directory not found."
    } else {
      errorMessage = e
    }
    const message = `<p>${_TRANSLATE('Error creating directory. Error: ')} ${errorMessage}</p>`
    console.log(message)
  }
}