/**
 * forms.json flags: `listed: false` hides a form and its records from every list; `archived: true` blocks starting it but keeps its records listed.
 */
// Platform forms open from their own screens, never from a list, so they are always unlisted. A form with no `listed` key is listed.
export const PLATFORM_FORMS = ['about', 'user-profile', 'reports', 'class-registration', 'student-registration',
  'form-internal-behaviour', 'attendance', 'scores'];

export const isUnlistedForm = (form: any) =>
  !!form && (PLATFORM_FORMS.indexOf(form.id) !== -1 || form.listed === false);

export const isStartableForm = (form: any) => !!form && !isUnlistedForm(form) && form.archived !== true;

/** The ids whose records no list shows, for filtering responses by `doc.form.id`. */
export const unlistedFormIds = (forms: Array<any>): Set<string> =>
  new Set((forms || []).filter(isUnlistedForm).map(form => form.id));
