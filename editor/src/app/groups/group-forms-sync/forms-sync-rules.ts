/**
 * The form sync screen's rules, pure over a forms.json array. One box per form: Download
 * (`couchdbSyncSettings.pull`), which is always by location (`filterByLocation: true`).
 * The user-profile form is locked: it can be switched off, never on.
 */
export const PROFILE_FORM_ID = 'user-profile';

export function isLocked(form: any): boolean {
  return !!form && form.id === PROFILE_FORM_ID;
}

const settingsOf = (form: any) => form.couchdbSyncSettings || {};

/** Flip Download with today's settings object. On the locked form only turning OFF is allowed. */
export function toggleDownload(forms: any[], formId: string): any[] {
  return forms.map(form => {
    if (form.id !== formId) { return form; }
    const current = settingsOf(form);
    if (isLocked(form) && !current.pull) { return form; }
    return { ...form, couchdbSyncSettings: { enabled: true, filterByLocation: true, push: true, pull: !current.pull } };
  });
}

/** Is the group sending other people's profiles to tablets? */
export function profileDownloadOn(forms: any[]): boolean {
  return forms.some(form => isLocked(form) && settingsOf(form).pull === true);
}

/** Download off on user-profile only; every other form is returned as it was. */
export function switchOffProfileDownload(forms: any[]): any[] {
  return forms.map(form => isLocked(form) ? { ...form, couchdbSyncSettings: { ...settingsOf(form), pull: false } } : form);
}
