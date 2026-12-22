import { tangyClassDesignDoc } from './_services/class-form.service';

/**
 * Design docs every user database needs for Teach.
 * Registered in the root injector (app.module.ts), not ClassModule: DEFAULT_USER_DOCS is read
 * when a user database is created, before any lazy module boots.
 */
export const ClassDocs = [
  tangyClassDesignDoc
];
