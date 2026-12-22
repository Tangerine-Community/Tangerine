import {
  PROFILE_FORM_ID, isLocked, toggleDownload, profileDownloadOn, switchOffProfileDownload
} from './forms-sync-rules';

const form = (id: string, couchdbSyncSettings?: any) => ({ id, title: id, couchdbSyncSettings });
const settingsOf = (forms: any[], id: string) => forms.find(f => f.id === id).couchdbSyncSettings;

describe('forms-sync-rules -- per-form Download, and the user-profile lock', () => {
  it('locks only the user-profile form', () => {
    expect(PROFILE_FORM_ID).toBe('user-profile');
    expect(isLocked(form('user-profile'))).toBe(true);
    expect(isLocked(form('observation'))).toBe(false);
  });

  it('toggleDownload on user-profile when off: unchanged -- other people\'s profiles cannot be switched on', () => {
    const forms = [form('user-profile'), form('observation')];
    expect(toggleDownload(forms, 'user-profile')).toEqual(forms);
    const off = [form('user-profile', { enabled: true, pull: false, push: true, filterByLocation: true })];
    expect(toggleDownload(off, 'user-profile')).toEqual(off);
  });

  it('ADMIT: toggleDownload on user-profile when on: turns it off', () => {
    const forms = [form('user-profile', { enabled: true, pull: true, push: true, filterByLocation: true })];
    expect(settingsOf(toggleDownload(forms, 'user-profile'), 'user-profile').pull).toBe(false);
  });

  it('toggleDownload on another form: today\'s settings object, flipping pull', () => {
    const forms = [form('observation')];
    expect(settingsOf(toggleDownload(forms, 'observation'), 'observation'))
      .toEqual({ enabled: true, filterByLocation: true, push: true, pull: true });
  });

  it('toggleDownload always sets By location, also on a form that had it off', () => {
    const off = [form('observation', { enabled: false, pull: false, push: false, filterByLocation: false })];
    expect(settingsOf(toggleDownload(off, 'observation'), 'observation'))
      .toEqual({ enabled: true, filterByLocation: true, push: true, pull: true });
  });

  it('profileDownloadOn reads only user-profile pull', () => {
    expect(profileDownloadOn([form('user-profile', { pull: true })])).toBe(true);
    expect(profileDownloadOn([form('user-profile'), form('observation', { pull: true })])).toBe(false);
  });

  it('switchOffProfileDownload turns user-profile pull off and leaves other forms untouched', () => {
    const other = form('observation', { enabled: true, pull: true, push: true, filterByLocation: false });
    const result = switchOffProfileDownload([form('user-profile', { enabled: true, pull: true, push: true, filterByLocation: true }), other]);
    expect(settingsOf(result, 'user-profile')).toEqual({ enabled: true, pull: false, push: true, filterByLocation: true });
    expect(result[1]).toBe(other);
  });
});
