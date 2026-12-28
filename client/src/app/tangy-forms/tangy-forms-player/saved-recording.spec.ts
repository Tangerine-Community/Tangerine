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

  it('tablet: nothing when the file was already uploaded', async () => {
    const mediaFilesDirEntry = folderWith({});
    expect(await request(await openForm({ window: { isCordovaApp: true }, mediaFilesDirEntry }))).toBeNull();
  });
});
