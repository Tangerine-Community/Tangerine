// app.module FIRST: the UserService import cycle, same as syncing-transport-choice.spec.ts.
import '../../../app.module';
import * as pako from 'pako';
import { SyncingService } from './syncing.service';

/**
 * A record the server refuses is set aside with its code and the rest still upload; set-aside
 * records are retried last, 3 times or after an edit. An outage, bad token or no network stops the upload.
 */
describe('SyncingService.push: refused records', () => {
  const USER = 'teacher1';
  const KEY = `sync-push-refused-ids:${USER}`;
  let answers: { [id: string]: any };
  let posted: string[];
  let vars: Map<string, any>;
  let queue: string[];
  let service: SyncingService;
  let docs: Map<string, any>;

  const refusal = (error = 'forbidden') => ({ status: 403, error: { error, reason: 'not yours' } });

  beforeEach(() => {
    answers = {};
    posted = [];
    vars = new Map();
    queue = ['a', 'b', 'c'];
    docs = new Map(queue.map(id => [id, { _id: id, _rev: '1-x', lastModified: 100, items: [{ inputs: [] }] }]));
    const db = {
      allDocs: async ({ keys }: any) => ({ rows: keys.map((id: string) => docs.has(id)
        ? { id, value: { rev: docs.get(id)._rev }, doc: docs.get(id) } : { key: id, error: 'not_found' }) }),
      get: async (id: string) => JSON.parse(JSON.stringify(docs.get(id))),
      upsert: async (id: string, diff: (doc: any) => any) => {
        const next = diff(docs.get(id));
        if (next) { docs.set(id, { ...next, _rev: `${parseInt(next._rev, 10) + 1}-y` }); }
      }
    };
    const http = {
      post: (_url: string, body: string) => {
        const id = JSON.parse(pako.inflate(body, { to: 'string' })).doc._id;
        posted.push(id);
        const answer = answers[id];
        return { toPromise: () => answer ? Promise.reject(answer) : Promise.resolve({ status: 'ok' }) };
      }
    };
    const appConfig = { getAppConfig: async () => ({ serverUrl: 'https://x/', groupId: 'group-1', uploadToken: 't' }) };
    const userService = { getUserProfile: async () => ({ _id: 'profile-1' }), getUserDatabase: async () => db };
    const variables = { get: async (k: string) => vars.get(k), set: async (k: string, v: any) => { vars.set(k, v); } };
    service = new SyncingService(appConfig as any, http as any, null, userService as any, variables as any, null, { uploadHeaders: async () => ({}) } as any);
    spyOn(service, 'getUploadQueue').and.callFake(async () => queue);
  });

  it('ADMIT: every record uploads, in queue order, and nothing is set aside', async () => {
    expect(await service.push(USER)).toBe(0);
    expect(posted).toEqual(['a', 'b', 'c']);
    expect(vars.get(KEY) || []).toEqual([]);
  });

  for (const [code, answer] of [
    ['forbidden', refusal('forbidden')],
    ['refused_document', refusal('refused_document')],
    ['409', { status: 409, error: { reason: 'Document update conflict.' } }],
    ['413', { status: 413 }]
  ] as [string, any][]) {
    it(`a ${code} refusal is set aside with its code and the rest still upload`, async () => {
      answers.a = answer;
      expect(await service.push(USER)).toBe(1);
      expect(posted).toEqual(['a', 'b', 'c']);
      expect(vars.get(KEY)).toEqual([{ id: 'a', reason: code, tries: 1, version: '100' }]);
    });
  }

  it('an account refusal (author_not_admitted) stops the upload and sets nothing aside', async () => {
    answers.a = refusal('author_not_admitted');
    await expectAsync(service.push(USER)).toBeRejected();
    expect(posted).toEqual(['a']);
    expect(vars.get(KEY)).toEqual([]);
  });

  it('the same unknown 403 code 3 times in a row stops the upload', async () => {
    answers.a = refusal(); answers.b = refusal(); answers.c = refusal();
    await expectAsync(service.push(USER)).toBeRejected();
    expect(posted).toEqual(['a', 'b', 'c']);
  });

  it('a known record code never stops the upload, however many', async () => {
    answers.a = refusal('refused_document'); answers.b = refusal('refused_document'); answers.c = refusal('refused_document');
    expect(await service.push(USER)).toBe(3);
  });

  it('a record refused 3 times is not sent again until it is edited', async () => {
    vars.set(KEY, [{ id: 'a', reason: 'forbidden', tries: 3, version: '100' }]);
    expect(await service.push(USER)).toBe(1);
    expect(posted).toEqual(['b', 'c']);
  });

  it('the upload stamp and its rollback do not count as an edit', async () => {
    vars.set(KEY, [{ id: 'a', reason: 'forbidden', tries: 2, version: '100' }]);
    answers.a = refusal();
    await service.push(USER);
    posted = [];
    await service.push(USER);
    expect(posted).toEqual(['b', 'c']);
  });

  it('an edited record is sent again after 3 tries', async () => {
    vars.set(KEY, [{ id: 'a', reason: 'forbidden', tries: 3, version: '99' }]);
    expect(await service.push(USER)).toBe(0);
    expect(posted).toEqual(['b', 'c', 'a']);
  });

  it('an old list entry with no tries is still sent again', async () => {
    vars.set(KEY, [{ id: 'a', reason: 'forbidden' }]);
    answers.a = refusal();
    await service.push(USER);
    expect(vars.get(KEY)).toEqual([{ id: 'a', reason: 'forbidden', tries: 1, version: '100' }]);
  });

  it('a refused record is tried again LAST at the next sync', async () => {
    vars.set(KEY, [{ id: 'a', reason: 'forbidden' }]);
    answers.a = refusal();
    expect(await service.push(USER)).toBe(1);
    expect(posted).toEqual(['b', 'c', 'a']);
  });

  it('a refused record that is now accepted leaves the list', async () => {
    vars.set(KEY, [{ id: 'a', reason: 'forbidden' }]);
    expect(await service.push(USER)).toBe(0);
    expect(vars.get(KEY)).toEqual([]);
  });

  it('a set-aside record deleted from the tablet leaves the list', async () => {
    vars.set(KEY, [{ id: 'gone', reason: 'forbidden' }]);
    await service.push(USER);
    expect(vars.get(KEY)).toEqual([]);
  });

  it('a set-aside record still on the tablet but not queued stays listed and counted', async () => {
    docs.set('x', { _id: 'x', _rev: '1-x', lastModified: 100, items: [{ inputs: [] }] });
    vars.set(KEY, [{ id: 'x', reason: 'forbidden', tries: 1, version: '100' }]);
    expect(await service.push(USER)).toBe(1);
    expect(posted).toEqual(['a', 'b', 'c']);
    expect(vars.get(KEY)).toEqual([{ id: 'x', reason: 'forbidden', tries: 1, version: '100' }]);
  });

  for (const [label, answer] of [
    ['an outage (500)', { status: 500, error: { error: 'upload_failed' } }],
    ['no network (0)', { status: 0 }],
    ['a bad upload token (401)', { status: 401, error: 'Permission denied' }],
    ['an unknown group (404)', { status: 404, error: { error: 'unknown_group' } }]
  ] as [string, any][]) {
    it(`${label} stops the upload, is not set aside, and keeps earlier refusals`, async () => {
      answers.a = refusal();
      answers.b = answer;
      await expectAsync(service.push(USER)).toBeRejected();
      expect(posted).toEqual(['a', 'b']);
      expect(vars.get(KEY)).toEqual([{ id: 'a', reason: 'forbidden', tries: 1, version: '100' }]);
    });
  }

  describe('sync() on the upload-only path', () => {
    beforeEach(() => {
      (service as any).appConfigService.getAppConfig = async () => ({ serverUrl: 'https://x/', groupId: 'group-1', uploadToken: 't' });
    });

    it('ADMIT: answers true when nothing was refused', async () => {
      expect(await service.sync(USER)).toBe(true);
    });

    it('answers a pushError naming how many records were refused', async () => {
      answers.a = refusal();
      answers.c = refusal('refused_document');
      const result: any = await service.sync(USER);
      expect(result.pushError).toContain('Records refused by the server: 2');
    });
  });
});
