/**
 * Runs one sync at a time per user. A call with the same arguments as the latest one shares its
 * result; a call with other arguments waits for it, then runs. Different users never wait or share.
 */
export class SyncLock {
  private latest = new Map<string, { args: string, promise: Promise<any> }>();

  /**
   * @param user the username whose database is synced
   * @param args the sync arguments, serialised, that decide whether a running sync can be shared
   * @param fn starts the sync
   * @returns the result of the shared or new sync
   */
  run<T>(user: string, args: string, fn: () => Promise<T>): Promise<T> {
    const current = this.latest.get(user);
    if (current && current.args === args) { return current.promise; }
    const promise: Promise<T> = current
      ? current.promise.catch(() => undefined).then(() => fn())
      : Promise.resolve().then(() => fn());
    const entry = { args, promise };
    this.latest.set(user, entry);
    const release = () => { if (this.latest.get(user) === entry) { this.latest.delete(user); } };
    promise.then(release, release);
    return promise;
  }
}
