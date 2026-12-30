// app.module FIRST: the UserService import cycle, same as go-home-after-submit.spec.ts.
import '../../app.module';
import { TangyFormsPlayerComponent } from './tangy-forms-player.component';

/**
 * A question asks for its saved recording with TANGY_MEDIA_REQUEST, as after an app restart (#3788).
 * The player answers from the PWA media queue or from the tablet's media folder.
 */
describe('TangyFormsPlayerComponent: a saved recording is given back to its question', () => {
  // Opens a form with response r1, with `extra` in place of the real stores. tangy-form itself is not
  // registered in the unit tests, so a plain element stands in for it.
  const openForm = async (extra: any) => {
    const formEl: any = Object.assign(document.createElement('div'), {
      response: { _id: 'r1' }, newResponse: () => {}, store: { getState: () => ({ items: [], form: {} }) }
    });
    const container = { innerHTML: '', querySelector: () => formEl };
    const p: any = Object.create(TangyFormsPlayerComponent.prototype);
    Object.assign(p, {
      _inject: {}, skipSaving: true, formId: 'f1', appConfig: {}, window: {}, container: { nativeElement: container },
      $rendered: { next: () => {} }, mediaFileWrites: new Map(),
      tangyFormsInfoService: { getFormInfo: async () => ({ id: 'f1' }) },
      tangyFormService: { getFormMarkup: async () => '' }
    }, extra);
    await p.render();
    return p;
  };

  // Sends the event as the audio question does: `provide` counts only while the event is handled.
  const request = async (p: any, tagName = 'TANGY-AUDIO-RECORDING') => {
    let provided: any = null;
    p.formEl.dispatchEvent(new CustomEvent('TANGY_MEDIA_REQUEST', {
      bubbles: true, detail: { value: { tagName, name: 'audio1' }, provide: (blob: any) => { provided = blob; } }
    }));
    expect(provided).not.toBeNull();
    return await provided;
  };

  const folderWith = (files: { [name: string]: Blob }) => ({
    getFile: (name: string, options: any, found: any, failed: any) => {
      expect(options.create).toBe(false);
      files[name] ? found({ file: (done: any) => done(files[name]) }) : failed({ code: 1 });
    }
  });

  it('PWA: from the media queue', async () => {
    const getBlob = jasmine.createSpy('getBlob').and.resolveTo(new Blob(['sound'], { type: 'audio/webm' }));
    const blob = await request(await openForm({ mediaQueueService: { getBlob } }));
    expect(getBlob).toHaveBeenCalledOnceWith('audio1_r1.weba');
    expect(await blob.text()).toBe('sound');
  });

  it('PWA: nothing when the file was already uploaded', async () => {
    const getBlob = () => Promise.reject({ status: 404 });
    expect(await request(await openForm({ mediaQueueService: { getBlob } }))).toBeNull();
  });

  it('tablet: from the media folder, as a playable audio file', async () => {
    const mediaFilesDirEntry = folderWith({ 'audio1_r1.weba': new Blob(['sound']) });
    const blob = await request(await openForm({ window: { isCordovaApp: true }, mediaFilesDirEntry }));
    expect(await blob.text()).toBe('sound');
    expect(blob.type).toBe('audio/webm');
  });

  it('tablet: also when the question asks before the media folder is open', async () => {
    const folder = folderWith({ 'audio1_r1.weba': new Blob(['sound']) });
    const resolveLocalFileSystemURL = (url: string, found: any, failed: any) => url === 'media/' ? found(folder) : failed({ code: 1 });
    const blob = await request(await openForm({ window: { isCordovaApp: true, resolveLocalFileSystemURL }, mediaFilesDir: 'media/' }));
    expect(blob && await blob.text()).toBe('sound');
  });

  it('tablet: nothing when the file was already uploaded', async () => {
    const mediaFilesDirEntry = folderWith({});
    expect(await request(await openForm({ window: { isCordovaApp: true }, mediaFilesDirEntry }))).toBeNull();
  });
});

/** The media folder after Stop: pieces arrive with TANGY_MEDIA_CHUNK, the whole file with TANGY_MEDIA_UPDATE. */
describe('TangyFormsPlayerComponent: a finished recording on the tablet', () => {
  const MB = 1024 * 1024;
  const urls: string[] = [];
  afterEach(() => urls.splice(0).forEach(url => URL.revokeObjectURL(url)));

  // A media folder in memory. `writes` holds the size of every write; `failAt` makes that write fail.
  const memoryFolder = (failAt = -1) => {
    const folder: any = { files: {}, writes: [] };
    folder.getFile = (name: string, options: any, found: any) => found({
      createWriter: (ready: any) => {
        const old: Blob = folder.files[name] || new Blob([]);
        let at = 0;
        const writer: any = {
          length: old.size,
          seek: (position: number) => { at = position; },
          truncate: (size: number) => { folder.files[name] = old.slice(0, size); setTimeout(() => writer.onwriteend({})); },
          write: (blob: Blob) => setTimeout(() => {
            folder.writes.push(blob.size);
            if (folder.writes.length - 1 === failAt) {
              if (writer.onerror) writer.onerror({ code: 9 });
            } else {
              folder.files[name] = new Blob([(folder.files[name] || new Blob([])).slice(0, at), blob]);
            }
            writer.onwriteend({});
          })
        };
        ready(writer);
      }
    });
    return folder;
  };

  const openForm = async (folder: any) => {
    const formEl: any = Object.assign(document.createElement('div'), {
      response: { _id: 'r1' }, newResponse: () => {}, store: { getState: () => ({ items: [], form: {} }) }
    });
    const queue = jasmine.createSpyObj('queue', ['startRecording', 'enqueueFileRef', 'finishRecording']);
    queue.enqueueFileRef.and.resolveTo();
    const finished = new Promise<void>(done => queue.finishRecording.and.callFake(async () => done()));
    const p: any = Object.create(TangyFormsPlayerComponent.prototype);
    Object.assign(p, {
      _inject: {}, skipSaving: false, formId: 'f1', appConfig: {}, window: { isCordovaApp: true },
      container: { nativeElement: { innerHTML: '', querySelector: () => formEl } },
      $rendered: { next: () => {} }, mediaFileWrites: new Map(), mediaFilesDir: 'media/', mediaFilesDirEntry: folder,
      variableService: { set: async () => {} }, mediaQueueService: queue,
      tangyFormsInfoService: { getFormInfo: async () => ({ id: 'f1' }) },
      tangyFormService: { getFormMarkup: async () => '' }
    });
    await p.render();
    const send = (type: string, value: any, detail: any = {}) => formEl.dispatchEvent(
      new CustomEvent(type, { bubbles: true, cancelable: true, detail: { value, ...detail } }));
    return { queue, finished, send };
  };

  const input = (blob: Blob, tagName = 'TANGY-VIDEO-CAPTURE') => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return { tagName, name: 'q1', value: url };
  };
  const bytes = (size: number, seed: number) => Uint8Array.from({ length: size }, (_, i) => (i * 7 + seed) % 251);
  const same = async (a: Blob, b: Blob) => {
    const [x, y] = [new Uint8Array(await a.arrayBuffer()), new Uint8Array(await b.arrayBuffer())];
    return x.length === y.length && x.every((byte, i) => byte === y[i]);
  };
  const pieces = [1500000, 1200000, 300].map((size, i) => new Blob([bytes(size, i)]));
  const whole = new Blob(pieces, { type: 'video/webm' });

  it('is not written again when all its pieces are saved', async () => {
    const folder = memoryFolder();
    const { queue, finished, send } = await openForm(folder);
    pieces.forEach((data, index) => send('TANGY_MEDIA_CHUNK', input(whole), { index, data }));
    send('TANGY_MEDIA_UPDATE', input(whole));
    await finished;
    expect(folder.writes).toEqual(pieces.map(piece => piece.size));
    expect(await same(folder.files['q1_r1.webm'], whole)).toBeTrue();
    expect(queue.enqueueFileRef.calls.mostRecent().args.slice(0, 2)).toEqual(['q1_r1.webm', 'media/q1_r1.webm']);
  });

  it('is written again in small parts when a piece failed', async () => {
    const folder = memoryFolder(1);
    const { finished, send } = await openForm(folder);
    pieces.forEach((data, index) => send('TANGY_MEDIA_CHUNK', input(whole), { index, data }));
    send('TANGY_MEDIA_UPDATE', input(whole));
    await finished;
    expect(await same(folder.files['q1_r1.webm'], whole)).toBeTrue();
    const again = folder.writes.slice(pieces.length);
    expect(again.length).toBeGreaterThan(1);
    expect(Math.max(...again)).toBeLessThanOrEqual(MB);
  });

  it('a new photo replaces the old one, also when both have the same size', async () => {
    const folder = memoryFolder();
    folder.files['q1_r1.jpg'] = new Blob([bytes(500, 1)]);
    const photo = new Blob([bytes(500, 2)], { type: 'image/jpeg' });
    const { finished, send } = await openForm(folder);
    send('TANGY_MEDIA_UPDATE', input(photo, 'TANGY-PHOTO-CAPTURE'));
    await finished;
    expect(await same(folder.files['q1_r1.jpg'], photo)).toBeTrue();
  });
});
