export const JS_PROTOCOL = 1;
export const OPS = ['hello', 'whoami', 'pendingCount'];

export interface MigrationSession {
  verified: boolean;
  nativeProtocol: number;
  op?: string | null;
  expectedGroupId?: string | null;
  args?: string | null;
  callerPackage?: string;
  serial?: string;
  certSha256?: string;
}

export interface MigrationDeps {
  appConfig: any;
  appVersion: string;
  getUsers: () => Promise<any[]>;
  getDeviceId: () => Promise<string>;
  getUploadQueue: (username: string) => Promise<any[]>;
}

export type MigrationOutcome = { ok: true, result: any } | { ok: false, error: string };

/**
 * Answers one verified migration call. Refuses unless the app config switches migration on,
 * the caller names this group, and neither its slip serial nor its signer is denied.
 * @param session the native session from getSession
 * @param deps app services the ops read from
 * @returns the result to hand back to the caller, or the error to cancel with
 */
export async function runMigrationOp(session: MigrationSession, deps: MigrationDeps): Promise<MigrationOutcome> {
  const config = deps.appConfig || {};
  if (!session || session.verified !== true) return { ok: false, error: 'not verified' };
  if (config.migrationEnabled !== true) return { ok: false, error: 'migration disabled' };
  if (!session.expectedGroupId || session.expectedGroupId !== config.groupId) return { ok: false, error: 'wrong group' };
  if ((config.migrationDenySerials || []).includes(session.serial) || (config.migrationDenyCerts || []).includes(session.certSha256)) {
    return { ok: false, error: 'caller denied' };
  }
  if (!OPS.includes(session.op)) return { ok: false, error: 'unsupported op' };
  try {
    return { ok: true, result: await OP_HANDLERS[session.op](session, deps) };
  } catch (e) {
    return { ok: false, error: 'op failed' };
  }
}

const accounts = async (deps: MigrationDeps) => (await deps.getUsers()).filter(u => u && u.username);

const OP_HANDLERS: { [op: string]: (s: MigrationSession, d: MigrationDeps) => Promise<any> } = {
  hello: async (s, d) => ({
    nativeProtocol: s.nativeProtocol, jsProtocol: JS_PROTOCOL, appVersion: d.appVersion,
    ops: OPS, groupId: d.appConfig.groupId, serverUrl: d.appConfig.serverUrl
  }),
  whoami: async (s, d) => ({
    deviceId: await d.getDeviceId(),
    users: (await accounts(d)).map(u => ({ username: u.username, userProfileId: u.userUUID }))
  }),
  pendingCount: async (s, d) => {
    const users = [];
    for (const u of await accounts(d)) {
      const queue = await d.getUploadQueue(u.username);
      users.push({ username: u.username, pending: Array.isArray(queue) ? queue.length : 0 });
    }
    return { total: users.reduce((n, u) => n + u.pending, 0), users };
  }
};
