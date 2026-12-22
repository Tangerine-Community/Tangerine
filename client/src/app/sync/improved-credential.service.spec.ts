/**
 * `ensureCentralAccount`: `ok` = account exists, `adopt` = exists under a name this device must take.
 */
// Import app.module first (UserService import cycle throws "before initialization" otherwise).
import '../app.module';
import { ImprovedCredentialService } from './improved-credential.service';
import { LockBoxService } from '../shared/_services/lock-box.service';
import { DB } from '../shared/_factories/db.factory';
import { sealPassword, openSealedPassword, SEAL_ITERATIONS } from './sealed-password';

describe('ImprovedCredentialService.ensureCentralAccount', () => {
  let service: any;
  let variables: Map<string, any>;
  let issueResponse: any;
  let renamed: Array<{ from: string, to: string }>;

  const LOCAL = '990001';
  const SERVER = 't990001';
  const markerFor = (username: string) => `improved-central-account-v2-${username}`;

  beforeEach(() => {
    variables = new Map();
    renamed = [];
    issueResponse = { ok: true, accountProvision: { ok: true, username: LOCAL, adopted: false } };

    // Built directly rather than through the injector: the method under test needs four collaborators,
    // none of which is the point of the test, and the real service drags in the whole sync module.
    service = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => ({ syncCompatibilityMode: 'improved' }) };
    service.variableService = {
      get: async (key: string) => variables.get(key),
      set: async (key: string, value: any) => { variables.set(key, value); }
    };
    service.userService = {
      renameUsername: async (from: string, to: string) => { renamed.push({ from, to }); }
    };
    service.postIssue = async () => issueResponse;
    // FINDING 58 - a marked device now CONFIRMS the account still exists before trusting the
    // marker. Default: the server agrees, which is the pre-existing behaviour.
    service.getAccountStatus = async () => ({ exists: true });
  });

  it('marks the device provisioned when the account carries the name it asked for', async () => {
    const result = await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(result.status).toBe('ok');
    expect(variables.get(markerFor(LOCAL))).toBe(true);
  });

  it('reports ADOPT when the profile\'s account lives under another username', async () => {
    issueResponse = { ok: true, accountProvision: { ok: true, adopted: true, username: SERVER } };

    const result = await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(result.status).toBe('adopt');
    expect(result.username).toBe(SERVER);
  });

  it('never marks the device provisioned under a name no account carries', async () => {
    // THE ORIGINAL BUG, IN ONE ASSERTION. The marker under the local name is what made the lie
    // permanent: it short-circuits every later call, so no login could ever correct the record.
    issueResponse = { ok: true, accountProvision: { ok: true, adopted: true, username: SERVER } };

    await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(variables.get(markerFor(LOCAL))).toBeUndefined();
    expect(variables.get(markerFor(SERVER))).toBe(true);
  });

  it('adopts this profile\'s own account name rather than offering an alias on a collision', async () => {
    issueResponse = { ok: false, accountProvision: { ok: false, reason: 'username_taken', profileUsername: SERVER } };

    const result = await service.ensureCentralAccount('shared', 'MyOwnPass1');

    expect(result.status).toBe('adopt');
    expect(result.username).toBe(SERVER);
  });

  it('still reports a plain COLLISION when this profile has no account of its own', async () => {
    issueResponse = { ok: false, accountProvision: { ok: false, reason: 'username_taken', profileUsername: null } };

    const result = await service.ensureCentralAccount('shared', 'MyOwnPass1');

    expect(result.status).toBe('collision');
    expect(result.username).toBeUndefined();
  });

  it('leaves the marker unset when offline, so the next login retries', async () => {
    service.postIssue = async () => null;

    const result = await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(result.status).toBe('offline');
    expect(variables.get(markerFor(LOCAL))).toBeUndefined();
  });

  it('skips outside improved mode', async () => {
    service.appConfigService = { getAppConfig: async () => ({ syncCompatibilityMode: 'legacy' }) };

    expect((await service.ensureCentralAccount(LOCAL, 'MyOwnPass1')).status).toBe('skipped');
  });

  /**
   * `res.ok` means the credential was issued, not that an account was created; the marker must not
   * claim provisioning on a refusal, and devices already marked wrongly must heal.
   */
  it('does not mark the device provisioned when the server refused to create the account', async () => {
    issueResponse = { ok: true, accountProvision: { ok: false, reason: 'password_too_weak' } };

    const result = await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(result.status).toBe('error');
    expect(variables.get(markerFor(LOCAL))).toBeUndefined();
  });

  it('does not mark the device provisioned when the server sent no account verdict at all', async () => {
    // A server older than D71: the credential issue succeeds and no account is created. Marking here
    // is what stranded the upgraded group.
    issueResponse = { ok: true };

    const result = await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(result.status).toBe('error');
    expect(variables.get(markerFor(LOCAL))).toBeUndefined();
  });

  it('clears a stale marker and provisions when the server holds no such account', async () => {
    variables.set(markerFor(LOCAL), true);
    service.getAccountStatus = async () => ({ exists: false });
    let posted = false;
    service.postIssue = async () => { posted = true; return issueResponse; };

    const result = await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(posted).toBe(true);
    expect(result.status).toBe('ok');
    expect(variables.get(markerFor(LOCAL))).toBe(true);
  });

  it('trusts the marker when the account check is unreachable, rather than re-sending the password', async () => {
    // Offline is not evidence of absence. A device that re-posted its password on every offline login
    // would be worse than one that waits for a check it can believe.
    variables.set(markerFor(LOCAL), true);
    service.getAccountStatus = async () => null;
    let posted = false;
    service.postIssue = async () => { posted = true; return issueResponse; };

    expect((await service.ensureCentralAccount(LOCAL, 'MyOwnPass1')).status).toBe('ok');
    expect(posted).toBe(false);
  });

  it('sends a HEALING device to the collision panel when the name has since been taken', async () => {
    // Clearing a false marker re-posts the provisioning request, so a healing device meets exactly the
    // verdicts a fresh one does. It must not silently re-mark itself, and it must not swallow the
    // collision -- the login screen offers sign-in-to-merge or rename from this status.
    variables.set(markerFor(LOCAL), true);
    service.getAccountStatus = async () => ({ exists: false });
    issueResponse = { ok: false, accountProvision: { ok: false, reason: 'username_taken', profileUsername: null } };

    const result = await service.ensureCentralAccount(LOCAL, 'MyOwnPass1');

    expect(result.status).toBe('collision');
    expect(variables.get(markerFor(LOCAL))).not.toBe(true);
  });

  it('short-circuits on an existing marker without posting', async () => {
    variables.set(markerFor(LOCAL), true);
    let posted = false;
    service.postIssue = async () => { posted = true; return issueResponse; };

    expect((await service.ensureCentralAccount(LOCAL, 'MyOwnPass1')).status).toBe('ok');
    expect(posted).toBe(false);
  });
});

describe('ImprovedCredentialService.adoptCentralUsername', () => {
  let service: any;
  let variables: Map<string, any>;
  let renamed: Array<{ from: string, to: string }>;

  beforeEach(() => {
    variables = new Map();
    renamed = [];
    service = Object.create(ImprovedCredentialService.prototype);
    service.variableService = {
      get: async (key: string) => variables.get(key),
      set: async (key: string, value: any) => { variables.set(key, value); }
    };
    service.userService = {
      renameUsername: async (from: string, to: string) => { renamed.push({ from, to }); }
    };
    // Finding 121: the rename now also moves the escrow lockbox.
    service.lockBoxService = { renameLockBox: async () => {} };
  });

  it('renames the local user and marks the adopted name provisioned', async () => {
    const now = await service.adoptCentralUsername('990001', 't990001');

    expect(now).toBe('t990001');
    expect(renamed).toEqual([{ from: '990001', to: 't990001' }]);
    expect(variables.get('improved-central-account-v2-t990001')).toBe(true);
  });

  it('does nothing when the names already agree', async () => {
    await service.adoptCentralUsername('t990001', 't990001');

    expect(renamed).toEqual([]);
  });

  it('keeps the device on its current name when the rename fails', async () => {
    // A half-adopted device — renamed nowhere but marked as though it had — would be worse than one
    // that simply tries again next login.
    service.userService = { renameUsername: async () => { throw new Error('local db locked'); } };

    const now = await service.adoptCentralUsername('990001', 't990001');

    expect(now).toBe('990001');
    expect(variables.get('improved-central-account-v2-t990001')).toBeUndefined();
  });
});

/**
 * A claim that never reached the server is persisted and replayed on every `issue()` until the
 * server answers (success, or a 403 refusal); a network failure must not discard it.
 * Admit case: a user with no pending claim keeps sending the same body as before.
 */
describe('ImprovedCredentialService — a pending claim survives until the server answers', () => {
  let service: any;
  let variables: Map<string, any>;
  let posted: Array<any>;
  let response: any;
  let thrown: any;

  const USER = 'asia';
  const pendingKey = `improved-pending-claim-${USER}`;

  beforeEach(() => {
    variables = new Map();
    posted = [];
    thrown = null;
    response = { ok: true, accessToken: 'a', refreshToken: 'r', trustState: 'trusted', accessExpiresAt: 'later' };

    service = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => ({ serverUrl: 'https://s/', groupId: 'g', uploadToken: 't' }) };
    service.variableService = {
      get: async (key: string) => variables.get(key),
      set: async (key: string, value: any) => { variables.set(key, value); }
    };
    service.userService = { getUserProfile: async () => ({ _id: 'roster-profile-1' }) };
    service.http = {
      post: (_url: string, body: any) => {
        posted.push(body);
        return { toPromise: async () => { if (thrown) { throw thrown } return response } };
      }
    };
    service.getDeviceId = async () => 'device-1';
    service.collectInventory = async () => ({});
  });

  it('keeps the claim when the issue POST could not reach the server', async () => {
    thrown = { status: 0 };

    const verdict = await service.registerWithClaim(USER, { claimCode: '0715657880' });

    expect(verdict).toBe('offline');
    expect(variables.get(pendingKey)).toEqual({ claimCode: '0715657880', qrToken: undefined, idempotencyKey: jasmine.any(String) });
  });

  // IDEMPOTENCY KEY (the Stripe pattern). The server spends a code once and records the device and
  // key that spent it; only a retry carrying the SAME key from the same device gets the credential
  // again. So the key is made once per claim, stored with it, and re-sent on every retry of it.
  it('sends an idempotency key with the claim and stores it with the pending claim', async () => {
    thrown = { status: 0 };
    await service.registerWithClaim(USER, { claimCode: '0715657880' });
    const key = posted[0].idempotencyKey;
    expect(typeof key).toBe('string');
    expect(key.length).toBeGreaterThanOrEqual(16);
    expect(variables.get(pendingKey).idempotencyKey).toBe(key);
  });

  it('re-sends the SAME key when the same claim is tried again', async () => {
    thrown = { status: 0 };
    await service.registerWithClaim(USER, { claimCode: '0715657880' });
    await service.registerWithClaim(USER, { claimCode: '0715657880' });
    expect(posted[1].idempotencyKey).toBe(posted[0].idempotencyKey);
  });

  it('a DIFFERENT claim gets a new key', async () => {
    thrown = { status: 0 };
    await service.registerWithClaim(USER, { claimCode: '0715657880' });
    await service.registerWithClaim(USER, { claimCode: '0700000000' });
    expect(posted[1].idempotencyKey).not.toBe(posted[0].idempotencyKey);
  });

  it('the replay on a code-less issue carries the stored key', async () => {
    variables.set(pendingKey, { claimCode: '0715657880', idempotencyKey: 'stored-key-123456' });
    await service.ensureCredential(USER);
    expect(posted[0].idempotencyKey).toBe('stored-key-123456');
  });

  it('replays the stored claim on the next code-less issue', async () => {
    variables.set(pendingKey, { claimCode: '0715657880' });

    await service.ensureCredential(USER);

    // THE defect, in one assertion: without this the body carries no claim, the server's claim
    // branch never runs, and `unconfirmed` gets written to the trust store for good.
    expect(posted.length).toBe(1);
    expect(posted[0].claimCode).toBe('0715657880');
  });

  it('stops replaying once the server has granted the claim', async () => {
    variables.set(pendingKey, { claimCode: '0715657880' });

    await service.ensureCredential(USER);

    expect(variables.get(pendingKey)).toBeFalsy();
  });

  it('stops replaying when the server refuses the claim outright', async () => {
    // 403 `claim_already_used` — the second device in a double-registration. The server evaluated
    // the code and said no; replaying it forever would never change that answer.
    variables.set(pendingKey, { claimCode: '0715657880' });
    thrown = { status: 403, error: { error: 'claim_already_used' } };

    await service.ensureCredential(USER);

    expect(variables.get(pendingKey)).toBeFalsy();
  });

  it('keeps the claim through a temporary lockout', async () => {
    // 429 is "not now", not "no". Discarding here would strand the one teacher whose code is known
    // to be correct.
    variables.set(pendingKey, { claimCode: '0715657880' });
    thrown = { status: 429, error: { error: 'too_many_code_attempts' } };

    await service.ensureCredential(USER);

    expect(variables.get(pendingKey)).toEqual({ claimCode: '0715657880' });
  });

  it('ADMIT: a user with no pending claim sends the body she always sent', async () => {
    await service.ensureCredential(USER);

    expect(posted.length).toBe(1);
    expect(posted[0].claimCode).toBeUndefined();
    expect(posted[0].claimToken).toBeUndefined();
    expect(posted[0].username).toBe(USER);
    expect(posted[0].userProfileId).toBe('roster-profile-1');
  });
});

/**
 * The pending claim carries the server's idempotency key; on a read or write error do not POST
 * (a new or unstored key strands the teacher on `claim_already_used`), retry later.
 */
describe('ImprovedCredentialService — an unreadable or unwritable pending claim never reaches the server', () => {
  let service: any;
  let variables: Map<string, any>;
  let posted: Array<any>;
  let failGet: boolean;
  let failSet: boolean;

  const USER = 'asia';
  const pendingKey = `improved-pending-claim-${USER}`;

  beforeEach(() => {
    variables = new Map();
    posted = [];
    failGet = false;
    failSet = false;
    service = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => ({ serverUrl: 'https://s/', groupId: 'g', uploadToken: 't' }) };
    service.variableService = {
      get: async (key: string) => { if (failGet && key === pendingKey) { throw new Error('IndexedDB read failed') } return variables.get(key) },
      set: async (key: string, value: any) => { if (failSet && key === pendingKey) { throw new Error('QuotaExceededError') } variables.set(key, value) }
    };
    service.userService = { getUserProfile: async () => ({ _id: 'roster-profile-1' }) };
    service.http = {
      post: (_url: string, body: any) => {
        posted.push(body);
        return { toPromise: async () => ({ ok: true, accessToken: 'a', refreshToken: 'r', trustState: 'trusted', accessExpiresAt: 'later' }) };
      }
    };
    service.getDeviceId = async () => 'device-1';
    service.collectInventory = async () => ({});
  });

  it('ADMIT: a readable, writable store registers the claim and clears it once trusted', async () => {
    const verdict = await service.registerWithClaim(USER, { claimCode: '0715657880' });
    expect(verdict).toBe('trusted');
    expect(posted.length).toBe(1);
    expect(variables.get(pendingKey)).toBeFalsy();
  });

  it('registerWithClaim does not POST with a fresh key when the stored claim cannot be read', async () => {
    variables.set(pendingKey, { claimCode: '0715657880', idempotencyKey: 'stored-key-123456' });
    failGet = true;
    const verdict = await service.registerWithClaim(USER, { claimCode: '0715657880' });
    expect(verdict).toBe('offline');
    expect(posted.length).toBe(0);
  });

  it('registerWithClaim does not POST a key it could not store', async () => {
    failSet = true;
    const verdict = await service.registerWithClaim(USER, { claimCode: '0715657880' });
    expect(verdict).toBe('offline');
    expect(posted.length).toBe(0);
  });

  it('a code-less issue does not POST without the claim when the stored claim cannot be read', async () => {
    variables.set(pendingKey, { claimCode: '0715657880', idempotencyKey: 'stored-key-123456' });
    failGet = true;
    const token = await service.ensureCredential(USER);
    // Sending the body WITHOUT the claim is the original defect: the server falls through to the entry
    // door and writes `unconfirmed` to the trust store for good.
    expect(posted.filter(b => !b.claimCode).length).toBe(0);
    expect(token).toBeNull();
  });

  it('a clear that cannot be written after the server granted trust does not undo the success', async () => {
    const verdict = await service.registerWithClaim(USER, { claimCode: '0715657880' });
    expect(verdict).toBe('trusted');
    failSet = true;
    variables.set(pendingKey, { claimCode: '0715657880', idempotencyKey: 'k' });
    const token = await service.ensureCredential(USER);
    expect(token).toBe('a');
  });
});

/**
 * A rename must move every value kept under the username: credential and refresh token, sync
 * cursors, claim in flight, escrow lockbox.
 */
describe('ImprovedCredentialService.renameLocalUser carries everything kept under the username', () => {
  let service: any;
  let variables: Map<string, any>;
  let renamed: Array<{ from: string, to: string }>;
  let lockBoxes: Array<{ from: string, to: string }>;
  const OLD = 'zawadi';
  const NEW = 'zawadi_01';
  const KEYS = (u: string) => [
    `improved-credential-${u}`, `improved-download-confirmed-${u}`, `improved-central-account-v2-${u}`,
    `improved-credential-refusal-${u}`, `improved-pending-claim-${u}`, `improved-forced-password-change-${u}`,
    `sync-push-refused-ids:${u}`, `improved-pull-scope-hash-${u}`,
    `sync-pull-last_seq--${u}`, `sync-push-last_seq--${u}`, `previousDeviceSyncLocations--${u}`,
    `previousCollectedAtLocations--${u}`, `previousAccessRevision--${u}`, `sync-pull-retry-ids--${u}`,
    `improved-pending-server-password-${u}`
  ];

  beforeEach(() => {
    variables = new Map();
    renamed = [];
    lockBoxes = [];
    service = Object.create(ImprovedCredentialService.prototype);
    service.variableService = {
      get: async (key: string) => variables.get(key),
      set: async (key: string, value: any) => { variables.set(key, value); }
    };
    service.userService = { renameUsername: async (from: string, to: string) => { renamed.push({ from, to }); } };
    service.lockBoxService = { renameLockBox: async (from: string, to: string) => { lockBoxes.push({ from, to }); } };
    KEYS(OLD).forEach((key, i) => variables.set(key, { seeded: i }));
  });

  it('every username-keyed value reads under the new name and is gone under the old', async () => {
    await service.renameLocalUser(OLD, NEW);
    const moved = KEYS(NEW).map(key => variables.get(key));
    expect(moved).toEqual(KEYS(OLD).map((_, i) => ({ seeded: i })));
    expect(KEYS(OLD).filter(key => variables.get(key) !== null && variables.get(key) !== undefined)).toEqual([]);
  });

  it('renames the account and the escrow lockbox', async () => {
    await service.renameLocalUser(OLD, NEW);
    expect(renamed).toEqual([{ from: OLD, to: NEW }]);
    expect(lockBoxes).toEqual([{ from: OLD, to: NEW }]);
  });

  it('the next issue under the new name carries the refresh token the old name held', async () => {
    variables.set(`improved-credential-${OLD}`, { accessToken: 'a', refreshToken: 'renewal-proof', trustState: 'trusted' });
    await service.renameLocalUser(OLD, NEW);
    expect((await service.getStored(NEW)).refreshToken).toBe('renewal-proof');
  });

  it('ADMIT: a value that was never set is not invented under the new name', async () => {
    variables.delete(`improved-pending-claim-${OLD}`);
    await service.renameLocalUser(OLD, NEW);
    expect(variables.has(`improved-pending-claim-${NEW}`)).toBe(false);
  });

  it('a failed account rename moves nothing', async () => {
    service.userService = { renameUsername: async () => { throw new Error('local db locked'); } };
    await expectAsync(service.renameLocalUser(OLD, NEW)).toBeRejected();
    expect(variables.get(`improved-credential-${NEW}`)).toBeUndefined();
    expect(lockBoxes).toEqual([]);
  });

  it('adoptCentralUsername goes through it', async () => {
    await service.adoptCentralUsername(OLD, NEW);
    expect(variables.get(`sync-pull-last_seq--${NEW}`)).toEqual({ seeded: 8 });
  });

  // A collision alias remembers the name she first typed, so a later clash offers root_NN again.
  it('renameToAlias renames and records the root; aliasRoot reads it back', async () => {
    await service.renameToAlias(OLD, 'zawadi_47', OLD);
    expect(renamed).toEqual([{ from: OLD, to: 'zawadi_47' }]);
    expect(await service.aliasRoot('zawadi_47')).toBe(OLD);
  });

  it('ADMIT: a name never renamed to an alias is its own root', async () => {
    expect(await service.aliasRoot('class_10')).toBe('class_10');
  });
});

describe('LockBoxService.renameLockBox (finding 121)', () => {
  let service: any;
  beforeEach(async () => {
    service = Object.create(LockBoxService.prototype);
    service.db = DB('test-lockbox-rename-121');
    const all = await service.db.allDocs();
    for (const row of all.rows) { await service.db.remove(row.id, row.value.rev); }
  });

  it('moves the escrow lockbox to the new username, keeping its contents, and removes the old one', async () => {
    await service.db.put({ _id: 'zawadi', escrow: { wraps: ['w'] }, contents: 'cipher' });
    await service.renameLockBox('zawadi', 'zawadi_01');
    const moved = await service.db.get('zawadi_01');
    expect(moved.escrow).toEqual({ wraps: ['w'] });
    expect(moved.contents).toBe('cipher');
    await expectAsync(service.db.get('zawadi')).toBeRejected();
  });

  it('ADMIT: a user with no lockbox renames without error', async () => {
    await expectAsync(service.renameLockBox('nobody', 'nobody_01')).toBeResolved();
  });
});

describe('ImprovedCredentialService.usernameAvailable names the profile it asks for (finding 121)', () => {
  let service: any;
  let urls: string[];
  beforeEach(() => {
    urls = [];
    service = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => ({ serverUrl: 'https://x/', groupId: 'g1', uploadToken: 't' }) };
    service.http = { get: (url: string) => { urls.push(url); return { toPromise: async () => ({ ok: true, available: true }) }; } };
  });

  it('sends the claimed profile id, so her own second tablet is not told her name is taken', async () => {
    await service.usernameAvailable('zawadi', 'p-a');
    expect(urls[0]).toContain('userProfileId=p-a');
  });

  it('ADMIT: without a profile the query is unchanged', async () => {
    await service.usernameAvailable('zawadi');
    expect(urls[0]).not.toContain('userProfileId');
  });
});

describe('ImprovedCredentialService.ensureCentralAccount carries the claimed flag (finding 121)', () => {
  let service: any;
  let issueResponse: any;
  beforeEach(() => {
    service = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => ({ syncCompatibilityMode: 'improved' }) };
    service.variableService = { get: async () => undefined, set: async () => {} };
    service.postIssue = async () => issueResponse;
  });

  it('a clash on a claimed profile reports claimed', async () => {
    issueResponse = { ok: true, accountProvision: { ok: false, reason: 'username_taken', claimed: true } };
    expect(await service.ensureCentralAccount('zawadi', 'P')).toEqual({ status: 'collision', claimed: true });
  });

  it('ADMIT: a clash without a claim reports claimed false', async () => {
    issueResponse = { ok: true, accountProvision: { ok: false, reason: 'username_taken' } };
    expect(await service.ensureCentralAccount('zawadi', 'P')).toEqual({ status: 'collision', claimed: false });
  });
});

/**
 * `isUserLocked` asks the server afresh (a stored trusted token must not short-circuit it) and is
 * true only for `user_locked`; offline is not locked, so the local login stands.
 */
describe('ImprovedCredentialService.isUserLocked (owner 2026-11-19)', () => {
  let service: any;
  let variables: Map<string, any>;
  let posts: number;
  let thrown: any;
  const USER = 'asia';

  beforeEach(() => {
    variables = new Map();
    posts = 0;
    thrown = null;
    service = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => ({ serverUrl: 'https://s/', groupId: 'g', uploadToken: 't' }) };
    service.variableService = {
      get: async (key: string) => variables.get(key),
      set: async (key: string, value: any) => { variables.set(key, value); }
    };
    service.userService = { getUserProfile: async () => ({ _id: 'roster-profile-1' }) };
    service.http = {
      post: () => {
        posts++;
        return { toPromise: async () => {
          if (thrown) { throw thrown }
          return { ok: true, accessToken: 'a', refreshToken: 'r', trustState: 'trusted', accessExpiresAt: new Date(Date.now() + 3600000).toISOString() }
        } };
      }
    };
    service.getDeviceId = async () => 'device-1';
    service.collectInventory = async () => ({});
  });

  it('is true when the server answers 423 user_locked', async () => {
    thrown = { status: 423, error: { error: 'user_locked' } };
    expect(await service.isUserLocked(USER)).toBe(true);
  });

  it('is false when the server issues a credential (the admit case)', async () => {
    expect(await service.isUserLocked(USER)).toBe(false);
  });

  it('is false when the server cannot be reached', async () => {
    thrown = { status: 0 };
    expect(await service.isUserLocked(USER)).toBe(false);
  });

  it('asks the server even while a fresh trusted token is stored', async () => {
    variables.set(`improved-credential-${USER}`, { accessToken: 'a', trustState: 'trusted', accessExpiresAt: new Date(Date.now() + 3600000).toISOString() });
    thrown = { status: 423, error: { error: 'user_locked' } };
    expect(await service.isUserLocked(USER)).toBe(true);
    expect(posts).toBe(1);
  });

  // "Already have an account? Sign in on this device" is the unlock door. While the user is locked the
  // server answers 423 user_locked; the screen must say "locked", not "could not reach the server".
  it('accountLogin: 423 user_locked is reported as locked', async () => {
    thrown = { status: 423, error: { error: 'user_locked' } };
    expect(await service.accountLogin(USER, 'pw')).toEqual({ ok: false, locked: true });
  });

  it('accountLogin: 401 is still reported as invalid, not locked', async () => {
    thrown = { status: 401, error: { error: 'invalid_credentials' } };
    expect(await service.accountLogin(USER, 'pw')).toEqual({ ok: false, invalid: true });
  });

  it('accountLogin: a credential is admitted (the admit case)', async () => {
    const res = await service.accountLogin(USER, 'pw');
    expect(res.ok).toBe(true);
  });
});

describe('ImprovedCredentialService — the password rule the server enforces (owner 2026-12-14)', () => {
  function makeService(appConfig: any, live: any) {
    const service: any = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => appConfig };
    service.variableService = { get: async () => undefined, set: async () => {} };
    service.getAccountStatus = async () => null;
    service.http = { get: () => ({ toPromise: async () => { if (live instanceof Error) { throw live } return live } }) };
    return service;
  }

  it('ensureCentralAccount reports WEAK when the server refuses the account for its password', async () => {
    const service = makeService({ syncCompatibilityMode: 'improved' }, null);
    service.postIssue = async () => ({ ok: true, accountProvision: { ok: false, reason: 'password_policy' } });
    expect((await service.ensureCentralAccount('asia', 'qwerty')).status).toBe('weak');
  });

  it('getPasswordRule takes the live rule from registration config', async () => {
    const service = makeService({ passwordPolicy: 'group-rule', passwordRecipe: 'group recipe' },
      { ok: true, registrationMode: 'open', passwordPolicy: 'server-rule', passwordRecipe: 'server recipe' });
    expect(await service.getPasswordRule()).toEqual({ policy: 'server-rule', recipe: 'server recipe' });
  });

  it('getPasswordRule falls back to the group rule in the app config when offline', async () => {
    const service = makeService({ passwordPolicy: 'group-rule', passwordRecipe: 'group recipe' }, new Error('offline'));
    expect(await service.getPasswordRule()).toEqual({ policy: 'group-rule', recipe: 'group recipe' });
  });
});

describe('sealed password: the old server password kept under the new one (owner 2026-12-15, B14)', () => {
  it('opens with the password it was sealed under', async () => {
    const sealed = await sealPassword('Qwerty12', 'Better-pass1', 1000);
    expect(await openSealedPassword(sealed, 'Better-pass1')).toBe('Qwerty12');
  });

  it('a wrong password opens nothing', async () => {
    const sealed = await sealPassword('Qwerty12', 'Better-pass1', 1000);
    expect(await openSealedPassword(sealed, 'Better-pass2')).toBeNull();
  });

  it('a changed blob opens nothing', async () => {
    const sealed: any = await sealPassword('Qwerty12', 'Better-pass1', 1000);
    const bytes = atob(sealed.data);
    sealed.data = btoa(String.fromCharCode(bytes.charCodeAt(0) ^ 1) + bytes.slice(1));
    expect(await openSealedPassword(sealed, 'Better-pass1')).toBeNull();
  });

  it('the readable password is never in the blob', async () => {
    const sealed = await sealPassword('Qwerty12', 'Better-pass1', 1000);
    expect(JSON.stringify(sealed)).not.toContain('Qwerty12');
  });

  it('without WebCrypto nothing is sealed (never stored readable)', async () => {
    expect(await sealPassword('Qwerty12', 'Better-pass1', 1000, null)).toBeNull();
  });

  it('the default cost is 600 000 PBKDF2 rounds', async () => {
    expect(SEAL_ITERATIONS).toBe(600000);
  });
});

describe('ImprovedCredentialService — the server password follows an offline change (owner 2026-12-15, B14)', () => {
  let service: any;
  let variables: Map<string, any>;
  let answer: any;
  const KEY = 'improved-pending-server-password-asia';

  beforeEach(() => {
    variables = new Map();
    answer = { ok: true };
    service = Object.create(ImprovedCredentialService.prototype);
    service.sealIterations = 1000;
    service.serverTimeoutMs = 50;
    service.variableService = {
      get: async (key: string) => variables.get(key),
      set: async (key: string, value: any) => { variables.set(key, value); }
    };
    service.changeAccountPassword = jasmine.createSpy('changeAccountPassword').and
      .callFake(() => (answer instanceof Promise ? answer : Promise.resolve(answer)));
  });

  it('online: the server takes the new password, checked against the old; nothing is kept', async () => {
    expect(await service.rotateServerPassword('asia', 'Qwerty12', 'Better-pass1')).toBe('rotated');
    expect(service.changeAccountPassword).toHaveBeenCalledWith('asia', 'Qwerty12', 'Better-pass1');
    expect(variables.get(KEY)).toBeFalsy();
  });

  it('offline: the old server password is kept, sealed under the new one', async () => {
    answer = { ok: false };
    expect(await service.rotateServerPassword('asia', 'Qwerty12', 'Better-pass1')).toBe('kept');
    expect(JSON.stringify(variables.get(KEY))).not.toContain('Qwerty12');
    expect(await service.pendingServerPassword('asia', 'Better-pass1')).toBe('Qwerty12');
  });

  it('a server that never answers is given up on in time and the old password is kept', async () => {
    answer = new Promise(() => {});
    const started = Date.now();
    expect(await service.rotateServerPassword('asia', 'Qwerty12', 'Better-pass1')).toBe('kept');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await service.pendingServerPassword('asia', 'Better-pass1')).toBe('Qwerty12');
  });

  it('the server no longer takes the old password (admin reset): nothing is kept', async () => {
    answer = { ok: false, invalid: true };
    expect(await service.rotateServerPassword('asia', 'Qwerty12', 'Better-pass1')).toBe('reset');
    expect(variables.get(KEY)).toBeFalsy();
  });

  it('next online login: the kept password rotates the server account, then is dropped', async () => {
    answer = { ok: false };
    await service.rotateServerPassword('asia', 'Qwerty12', 'Better-pass1');
    answer = { ok: true };
    expect(await service.syncServerPassword('asia', 'Better-pass1')).toBe('rotated');
    expect(service.changeAccountPassword).toHaveBeenCalledWith('asia', 'Qwerty12', 'Better-pass1');
    expect(variables.get(KEY)).toBeFalsy();
  });

  it('next login still offline: the kept password stays for the next try', async () => {
    answer = { ok: false };
    await service.rotateServerPassword('asia', 'Qwerty12', 'Better-pass1');
    expect(await service.syncServerPassword('asia', 'Better-pass1')).toBe('kept');
    expect(await service.pendingServerPassword('asia', 'Better-pass1')).toBe('Qwerty12');
  });

  it('next login after an admin reset: the kept password is dropped', async () => {
    answer = { ok: false };
    await service.rotateServerPassword('asia', 'Qwerty12', 'Better-pass1');
    answer = { ok: false, invalid: true };
    expect(await service.syncServerPassword('asia', 'Better-pass1')).toBe('reset');
    expect(variables.get(KEY)).toBeFalsy();
  });

  it('ADMIT: nothing kept means no server call at login', async () => {
    expect(await service.syncServerPassword('asia', 'Better-pass1')).toBe('none');
    expect(service.changeAccountPassword).not.toHaveBeenCalled();
  });

  it('a blob that no longer opens is dropped, not sent', async () => {
    variables.set(KEY, { v: 1, iterations: 1000, salt: 'AAAA', iv: 'AAAAAAAAAAAAAAAA', data: 'AAAA' });
    expect(await service.syncServerPassword('asia', 'Better-pass1')).toBe('none');
    expect(service.changeAccountPassword).not.toHaveBeenCalled();
    expect(variables.get(KEY)).toBeFalsy();
  });
});

describe('ImprovedCredentialService — a server that never answers (owner 2026-12-15, gap 1)', () => {
  let service: any;
  let reply: () => Promise<any>;
  const forever = () => new Promise<any>(() => {});
  const within = (ms: number, work: Promise<any>) => Promise.race([
    work, new Promise((_, reject) => setTimeout(() => reject(new Error('still waiting after ' + ms + ' ms')), ms))
  ]);

  beforeEach(() => {
    reply = forever;
    service = Object.create(ImprovedCredentialService.prototype);
    service.serverTimeoutMs = 50;
    service.appConfigService = { getAppConfig: async () => ({ syncCompatibilityMode: 'improved', serverUrl: 'https://s/', groupId: 'g', uploadToken: 't' }) };
    const variables = new Map<string, any>();
    service.variableService = {
      get: async (key: string) => variables.get(key),
      set: async (key: string, value: any) => { variables.set(key, value); }
    };
    service.userService = { getUserProfile: async () => ({ _id: 'roster-profile-1' }) };
    service.http = {
      post: () => ({ toPromise: () => reply() }),
      get: () => ({ toPromise: () => reply() })
    };
    service.getDeviceId = async () => 'device-1';
    service.collectInventory = async () => ({});
  });

  it('login creating the server account gives up and carries on', async () => {
    const result: any = await within(1000, service.ensureCentralAccount('asia', 'Better-pass1'));
    expect(result.status).toBe('error');
  });

  it('the lock check at login gives up and does not lock her out', async () => {
    expect(await within(1000, service.isUserLocked('asia'))).toBe(false);
  });

  it('"Sign in on this device" gives up and says the server cannot be reached', async () => {
    const result: any = await within(1000, service.accountLogin('asia', 'Better-pass1'));
    expect(result.ok).toBe(false);
    expect(result.invalid).toBeFalsy();
    expect(result.locked).toBeFalsy();
  });

  it('a server that answers in time is still heard (admit)', async () => {
    reply = () => new Promise(resolve => setTimeout(() => resolve({ ok: true, accountProvision: { ok: true, username: 'asia' } }), 10));
    const result: any = await within(1000, service.ensureCentralAccount('asia', 'Better-pass1'));
    expect(result.status).toBe('ok');
  });
});

/**
 * The device list joins `appVersion` to a release's `buildId` to show its version tag. The build id
 * lives in an asset file the release writes, never in app-config.json.
 */
describe('ImprovedCredentialService.collectInventory', () => {
  let service: any;
  let requested: Array<string>;
  let buildIdReply: () => Promise<any>;

  beforeEach(() => {
    requested = [];
    buildIdReply = async () => 'c0ffee00-0000-4000-8000-000000000001\n';
    service = Object.create(ImprovedCredentialService.prototype);
    service.appConfigService = { getAppConfig: async () => ({ syncCompatibilityMode: 'improved' }) };
    service.http = {
      get: (url: string) => {
        requested.push(url);
        return { toPromise: () => buildIdReply() };
      }
    };
  });

  it('reports the build id the release wrote into the assets', async () => {
    const inventory = await service.collectInventory();

    expect(requested).toContain('./assets/tangerine-build-id');
    expect(inventory.appVersion).toBe('c0ffee00-0000-4000-8000-000000000001');
  });

  it('reports no app version when the asset is missing', async () => {
    buildIdReply = async () => { throw new Error('404'); };

    const inventory = await service.collectInventory();

    expect(inventory.appVersion).toBeNull();
  });

  it('never reads the build id out of app-config.json', async () => {
    service.appConfigService = { getAppConfig: async () => ({ releaseUuid: 'from-app-config' }) };

    const inventory = await service.collectInventory();

    expect(inventory.appVersion).not.toBe('from-app-config');
  });
});
