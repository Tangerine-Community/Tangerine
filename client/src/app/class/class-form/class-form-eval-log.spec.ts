// IMPORTED FOR ITS SIDE EFFECT, NOT ITS EXPORTS, AND IT MUST COME FIRST. See the same note in
// teach-api.service.spec.ts: the class services and UserService form an import cycle, and booting
// the graph from a spec instead of from main.ts throws at module scope.
import '../../app.module';
import { ClassFormComponent } from './class-form.component';

/**
 * The eval-log row is written at save, by `saveResponse`, alongside the change-feed producer.
 * The row id is deterministic, so both producers upsert one row.
 * Logging must never be able to break saving.
 */
describe('saveResponse writes the eval-log row, on the save path itself', () => {
  /** Everything `saveResponse` touches, and nothing else. */
  const rig = (options: { stored?: any, logThrows?: boolean } = {}) => {
    const logged: any[] = [];
    const saves: any[] = [];
    let rev = 1;
    let stored: any = options.stored === undefined
      ? { _id: 'r1', _rev: 'rev-1', collection: 'TangyFormResponse' }
      : options.stored;

    const tangyFormService: any = {
      getResponse: async (id: string) => (stored ? Object.assign({}, stored) : stored),
      saveResponse: async (doc: any) => {
        saves.push(doc);
        rev++;
        stored = Object.assign({}, doc, { _rev: 'rev-' + rev });
        return stored;
      }
    };
    const teach: any = {
      handleEvalLogChange: async (doc: any) => {
        logged.push(doc);
        if (options.logThrows) { throw new Error('the log is not the data'); }
      }
    };
    const component: any = new ClassFormComponent(
      null as any, null as any, null as any, teach, tangyFormService,
      null as any, null as any, { detach: () => {} } as any
    );
    return { component, logged, saves, current: () => stored };
  };

  /** A response as the form player hands it to `saveResponse`. */
  const state = (over: any = {}) => Object.assign({
    _id: 'r1',
    collection: 'TangyFormResponse',
    complete: true,
    form: { id: 'form-awali' },
    classId: 'class-awali',
    metadata: { studentRegistrationDoc: { id: 'stu1', classId: 'class-awali' } }
  }, over);

  it('hands the SAVED document to the eval log, not the one it read before saving', async () => {
    const { component, logged } = rig();
    await component.saveResponse(state());
    expect(logged.length).toBe(1);
    expect(logged[0]._id).toBe('r1');
    // The revision AFTER the save. Logging the pre-save read would hand a stale `_rev` to a writer
    // that updates the document, which is a 409 and a row that never lands.
    expect(logged[0]._rev).toBe('rev-2');
  });

  it('logs a completed form that is only being REVIEWED, where nothing is re-saved', async () => {
    // This branch deliberately writes nothing (the teacher is reading her own finished work), so
    // the change feed produces nothing either. Logging here is what heals a row an earlier build
    // never wrote: the upsert is idempotent, so a row that is already right is rewritten unchanged.
    const stored = { _id: 'r1', _rev: 'rev-1', complete: true, form: { hasSummary: false } };
    const { component, logged, saves } = rig({ stored });
    await component.saveResponse(state());
    expect(saves.length).toBe(0);
    expect(logged.length).toBe(1);
  });

  // THE LOG IS NOT THE DATA. A throw here used to be impossible because there was no call; now
  // that there is one, it must not be able to lose a response.
  it('saves the response even when logging throws', async () => {
    const { component, saves, current } = rig({ logThrows: true });
    let threw = false;
    try { await component.saveResponse(state({ complete: false })); } catch (e) { threw = true; }
    expect(threw).toBe(false);
    expect(saves.length).toBe(1);
    expect(current()._rev).toBe('rev-2');
  });

  it('still announces the save to its subscribers when logging throws', async () => {
    const { component } = rig({ logThrows: true });
    const seen: any[] = [];
    component.$saved.subscribe((doc: any) => seen.push(doc));
    await component.saveResponse(state({ complete: false }));
    expect(seen.length).toBe(1);
    expect(component.response._id).toBe('r1');
  });
});
