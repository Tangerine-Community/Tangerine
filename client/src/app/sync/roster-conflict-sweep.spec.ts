import PouchDB from 'pouchdb';
import { rosterRevsToRemove, sweepRosterConflicts } from './roster-conflict-sweep';

const LOCAL = '2-a43a2465ae44b36c1971dbd7a2e6e967';
const SERVER = '2-6bfcf24cd468cc50cfbac1b9bad271d4';
const ROOT = '1-203f46ee92b0b0c5eab71a428db8791c';

const rosterDoc = (over: any = {}) => Object.assign(
  { _id: 'class-1', _rev: LOCAL, _conflicts: [SERVER], rosterOwned: true, form: { id: 'class-registration' } },
  over
);

describe('rosterRevsToRemove', () => {
  it('removes a winning revision the server does not hold', () => {
    expect(rosterRevsToRemove(rosterDoc(), [LOCAL])).toEqual([LOCAL]);
  });

  it('removes a losing revision the server does not hold', () => {
    expect(rosterRevsToRemove(rosterDoc({ _rev: SERVER, _conflicts: [LOCAL] }), [LOCAL])).toEqual([LOCAL]);
  });

  it('never removes a revision the server holds', () => {
    expect(rosterRevsToRemove(rosterDoc(), [LOCAL])).not.toContain(SERVER);
    expect(rosterRevsToRemove(rosterDoc(), [])).toEqual([]);
  });

  it('never touches a document that is not roster-owned', () => {
    expect(rosterRevsToRemove(rosterDoc({ rosterOwned: false }), [LOCAL])).toEqual([]);
    expect(rosterRevsToRemove(rosterDoc({ rosterOwned: undefined }), [LOCAL])).toEqual([]);
    expect(rosterRevsToRemove(rosterDoc({ rosterOwned: 'yes' }), [LOCAL])).toEqual([]);
  });

  it('removes nothing when the server holds none of the leaves', () => {
    expect(rosterRevsToRemove(rosterDoc(), [LOCAL, SERVER])).toEqual([]);
  });

  it('removes nothing from a document without conflicts', () => {
    expect(rosterRevsToRemove(rosterDoc({ _conflicts: undefined }), [LOCAL])).toEqual([]);
    expect(rosterRevsToRemove(rosterDoc({ _conflicts: [] }), [LOCAL])).toEqual([]);
  });
});

describe('sweepRosterConflicts', () => {
  let db: any;
  let name: string;

  /** Writes one revision with an explicit parent, without generating a new rev id. */
  const putRev = (doc: any, rev: string, parent?: string) => {
    const [start, id] = rev.split('-');
    const ids = parent ? [id, parent.split('-')[1]] : [id];
    return db.bulkDocs([{ ...doc, _rev: rev, _revisions: { start: Number(start), ids } }], { new_edits: false });
  };

  /** A class with a tablet-stamped leaf and a server-closed leaf at the same generation. */
  const strandedClass = async (id: string, extra: any = {}) => {
    await putRev({ _id: id, form: { id: 'class-registration' }, ...extra }, ROOT);
    await putRev({ _id: id, form: { id: 'class-registration' }, collectedAt: { School: 'S' }, ...extra }, LOCAL, ROOT);
    await putRev({ _id: id, form: { id: 'class-registration' }, closed: true, archived: true, ...extra }, SERVER, ROOT);
  };

  /** A remote that holds every revision except the given ones. */
  const remoteLacking = (localOnly: string[]) => ({
    revsDiff: jasmine.createSpy('revsDiff').and.callFake(async (req: any) => {
      const out: any = {};
      Object.keys(req).forEach(id => {
        const missing = req[id].filter((r: string) => localOnly.includes(r));
        if (missing.length) { out[id] = { missing }; }
      });
      return out;
    })
  });

  beforeEach(() => {
    name = 'roster-sweep-' + Math.random().toString(36).slice(2);
    db = new PouchDB(name);
  });

  afterEach(async () => { await db.destroy(); });

  it('lets the server close win on a class the tablet stamped', async () => {
    await strandedClass('class-1', { rosterOwned: true });
    expect((await db.get('class-1'))._rev).toBe(LOCAL);

    const removed = await sweepRosterConflicts(db, remoteLacking([LOCAL]));

    const healed = await db.get('class-1', { conflicts: true });
    expect(removed).toBe(1);
    expect(healed._rev).toBe(SERVER);
    expect(healed.closed).toBe(true);
    expect(healed.archived).toBe(true);
    expect(healed._conflicts).toBeUndefined();
  });

  it('leaves a conflicted record that is not roster-owned untouched', async () => {
    await strandedClass('mine');
    const remote = remoteLacking([LOCAL]);

    const removed = await sweepRosterConflicts(db, remote);

    const doc = await db.get('mine', { conflicts: true });
    expect(removed).toBe(0);
    expect(doc._rev).toBe(LOCAL);
    expect(doc._conflicts).toEqual([SERVER]);
    expect(remote.revsDiff).not.toHaveBeenCalled();
  });

  it('does nothing and does not throw when the server cannot be reached', async () => {
    await strandedClass('class-1', { rosterOwned: true });
    const remote = { revsDiff: () => Promise.reject(new Error('offline')) };

    const removed = await sweepRosterConflicts(db, remote);

    expect(removed).toBe(0);
    expect((await db.get('class-1'))._rev).toBe(LOCAL);
  });

  it('heals every stranded class across more than one page', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) { await strandedClass(id, { rosterOwned: true }); }

    const removed = await sweepRosterConflicts(db, remoteLacking([LOCAL]), 2);

    expect(removed).toBe(5);
    for (const id of ['a', 'b', 'c', 'd', 'e']) { expect((await db.get(id))._rev).toBe(SERVER); }
  });
});
