import { GroupsService } from './groups.service';

/**
 * publishSurvey: a '/' in the title must be percent-encoded in the release URL (one segment),
 * and the uuid from the publish response (not the title) must be the body's uploadKey.
 */
describe('GroupsService.publishSurvey URL encoding', () => {
  const KEY = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  const TITLE = 'Internal/External Behaviors';
  let posts: Array<{ url: string; body: any }>;
  let service: GroupsService;

  beforeEach(() => {
    posts = [];
    const httpClientStub: any = {
      post: (url: string, body: any, _opts?: any) => ({
        toPromise: async () => {
          posts.push({ url, body });
          // The first post is /onlineSurvey/publish (observe:'response'); it returns the minted key.
          if (url.indexOf('/onlineSurvey/publish/') === 0) { return { body: { uploadKey: KEY } }; }
          // What releases.js answers for a release that worked.
          return { statusCode: 200, data: 'ok' };
        }
      })
    };
    service = new GroupsService({} as any, httpClientStub, { handleError: () => {} } as any);
  });

  it('percent-encodes a slash in the title so it stays ONE URL segment, and sends the uuid in the body', async () => {
    await service.publishSurvey('group-a', 'form-internal-behaviour', 'prod', TITLE, false);

    const release = posts.find(p => p.url.indexOf('/editor/release-online-survey-app/') === 0);
    expect(release).toBeTruthy();

    // The encoded title is present as a single segment...
    expect(release!.url).toContain(encodeURIComponent(TITLE)); // Internal%2FExternal%20Behaviors
    // ...and there is NO raw slash left in the title portion (everything after `/prod/`).
    const titlePart = release!.url.split('/prod/')[1];
    expect(titlePart.indexOf('/')).toBe(-1);

    // The key handed to the release is the minted uuid, never the title.
    expect(release!.body.uploadKey).toBe(KEY);
    expect(release!.body.uploadKey).not.toBe(TITLE);
  });
});

/**
 * A failed publish/unpublish must reach the screen. The server now answers 409/504/500 when the group
 * document could not be saved; the service used to swallow every error, so the screen then said
 * "Survey Un-published Successfully." while the survey stayed live with a valid upload key.
 */
describe('GroupsService publish/unpublish failures', () => {
  const failing = (status: number) => ({
    toPromise: async () => { throw { status, error: 'Could not unpublish survey' }; }
  });

  it('unPublishSurvey rejects when the server could not save, so the screen does not claim success', async () => {
    const http: any = { put: () => failing(409), get: () => ({ toPromise: async () => ({}) }) };
    const service = new GroupsService({} as any, http, { handleError: () => {} } as any);
    let rejected = false;
    try { await service.unPublishSurvey('group-a', 'form-a'); } catch (e) { rejected = true; }
    expect(rejected).toBe(true);
  });

  // Run-5 #13: unreleasing deletes the survey's release, so it is a POST (the server no longer answers GET).
  it('unPublishSurvey unreleases with POST, never GET', async () => {
    const calls: string[] = [];
    const ok = (body: any) => ({ toPromise: async () => body });
    const http: any = {
      put: (url: string) => { calls.push('PUT ' + url); return ok({}); },
      post: (url: string) => { calls.push('POST ' + url); return ok({ statusCode: 200 }); },
      get: (url: string) => { calls.push('GET ' + url); return ok({ statusCode: 200 }); },
    };
    const service = new GroupsService({} as any, http, { handleError: () => {} } as any);
    await service.unPublishSurvey('group-a', 'form-a');
    expect(calls).toEqual(['PUT /onlineSurvey/unpublish/group-a/form-a', 'POST /editor/unrelease-online-survey-app/group-a/form-a/prod']);
  });

  it('publishSurvey rejects when the server could not save', async () => {
    const http: any = { post: () => failing(504) };
    const service = new GroupsService({} as any, http, { handleError: () => {} } as any);
    let rejected = false;
    try { await service.publishSurvey('group-a', 'form-a', 'prod', 'Title', false); } catch (e) { rejected = true; }
    expect(rejected).toBe(true);
  });
});

describe('GroupsService.updateSyncSettings', () => {
  it('posts only the sync settings to the group-scoped sync route', async () => {
    const posts: Array<{ url: string; body: any }> = [];
    const http: any = { post: (url: string, body: any) => ({ toPromise: async () => { posts.push({ url, body }); return 'success'; } }) };
    const service = new GroupsService({} as any, http, { handleError: () => {} } as any);

    await service.updateSyncSettings('group-a', { mode: 'improved' }, true);

    expect(posts.length).toBe(1);
    expect(posts[0].url).toBe('/nest/group/sync/group-a');
    expect(posts[0].body).toEqual({ improvedSync: { mode: 'improved' }, resetUserSyncSettings: true });
  });

  it('has no whole-document updateGroup left to call', () => {
    expect((GroupsService.prototype as any).updateGroup).toBeUndefined();
  });
});

/**
 * The general group read now carries only id, label, created and the sync mode. Each part that is
 * secret or owned by a permission has its own gated read, and these are the editor's ways to it.
 */
describe('GroupsService per-part reads', () => {
  function serviceRecordingGets(reply: any) {
    const gets: string[] = [];
    const http: any = { get: (url: string) => ({ toPromise: async () => { gets.push(url); return reply; } }) };
    return { gets, service: new GroupsService({} as any, http, { handleError: () => {} } as any) };
  }

  it('getSyncSettings reads the gated sync route', async () => {
    const { gets, service } = serviceRecordingGets({ mode: 'improved', entryCode: 'K7' });
    expect(await service.getSyncSettings('group-a')).toEqual({ mode: 'improved', entryCode: 'K7' });
    expect(gets).toEqual(['/nest/group/sync/group-a']);
  });

  it('getReleases reads the gated release history route', async () => {
    const { gets, service } = serviceRecordingGets([{ buildId: 'b1' }]);
    expect(await service.getReleases('group-a')).toEqual([{ buildId: 'b1' }]);
    expect(gets).toEqual(['/nest/group/releases/group-a']);
  });

  it('getOnlineSurveys reads the member survey list and unwraps it', async () => {
    const { gets, service } = serviceRecordingGets({ data: [{ formId: 'f1', published: true }] });
    expect(await service.getOnlineSurveys('group-a')).toEqual([{ formId: 'f1', published: true }]);
    expect(gets).toEqual(['/onlineSurvey/getOnlineSurveys/group-a']);
  });
});
