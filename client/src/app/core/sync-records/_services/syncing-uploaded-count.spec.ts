// app.module FIRST: the UserService import cycle, same as syncing-transport-choice.spec.ts.
import '../../../app.module';
import { TangyFormsQueries } from '../../../tangy-forms/tangy-forms.queries';
import { SyncingService } from './syncing.service';

/** The Synced number on the Sync page, read through the real view map functions. */
describe('SyncingService.getDocsUploaded: records counted as synced', () => {
  const record = (_id: string, complete: boolean, uploaded: boolean, formId = 'form-1') => ({
    _id, complete, collection: 'TangyFormResponse', form: { id: formId },
    lastModified: 100, tangerineModifiedOn: 100, ...uploaded ? { uploadDatetime: 200 } : {}
  });
  const docs = [
    record('finished-1', true, true),
    record('finished-2', true, true),
    record('unfinished', false, true),
    record('profile', false, true, 'user-profile'),
    record('finished-waiting', true, false),
    record('unfinished-waiting', false, false)
  ];

  const countedWith = async (uploadUnlockedFormReponses: boolean) => {
    const db = {
      query: async (name: string) => {
        const rows: any[] = [];
        for (const doc of docs) {
          const emit = (key: any, value: any) => rows.push({ id: doc._id, key, value });
          new Function('emit', `return (${TangyFormsQueries[name.replace('tangy-form/', '')].map})`)(emit)(doc);
        }
        return { rows };
      }
    };
    const appConfig = { getAppConfig: async () => ({ uploadUnlockedFormReponses }) };
    const userService = { getUserDatabase: async () => db };
    const service = new SyncingService(appConfig as any, null, null, userService as any, null, null, null);
    return (await service.getDocsUploaded('teacher1')).map(row => row.id).sort();
  };

  it('counts finished and unfinished uploaded records when unfinished records upload', async () => {
    expect(await countedWith(true)).toEqual(['finished-1', 'finished-2', 'profile', 'unfinished']);
  });

  it('counts only finished uploaded records when unfinished records do not upload', async () => {
    expect(await countedWith(false)).toEqual(['finished-1', 'finished-2']);
  });
});
