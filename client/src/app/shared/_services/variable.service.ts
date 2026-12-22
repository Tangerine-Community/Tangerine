import { Injectable } from '@angular/core';
import { DB } from '../_factories/db.factory';

@Injectable({
  providedIn: 'root'
})

/**
 * The VariablesService database is only for non-sensitive data. It is currently stored in an un-encrypted database.
 */
export class VariableService {

  db = DB('tangerine-variables')

  constructor() { }

  /**
   * Keys that belong to a user, not the device (the variables db is per device, records dbs per user).
   * Never fall back to the unscoped value: it would hand one user another's pointer.
   */
  userScopedFields = [
    'class-currentClassId', 'class-curriculumId', 'class-classIndex', 'class-currentItemId',
    'incomplete-response-id'
  ]

  /**
   * The document id a name resolves to: `<username>::<name>` for user-scoped keys, else the bare name.
   * Reads window['currentUser'] because injecting UserService would be an import cycle.
   */
  private docId(name) {
    if (!this.userScopedFields.includes(name)) { return name }
    const user = window['currentUser']
    return user ? `${user}::${name}` : ''
  }

  deprecatedLocalStorageFields = [
    'languageCode','installed','installed','languageDirection','ran-update-v3.4.0',
    'ran-update-v3.7.5','ran-update-v3.8.0','ran-update-v3.9.0','ran-update-v3.9.1','ran-update-v3.12.0'
  ]

  /**
   * For backward comparability, checks if deprecatedLocalStorageFields includes `name` and is in localStorage.
   * If it is, adds it to VariableService db and removes it from localStorage
   * @param name
   */
  async get(name) {
    let value;
    if (this.deprecatedLocalStorageFields.includes(name)) {
      value = localStorage.getItem(name);
    }
    if (value) {
      await this.set(name, value)
      localStorage.removeItem(name)
      return value
    } else {
      const id = this.docId(name)
      if (!id) { return undefined }
      try {
        return (await this.db.get(id)).value
      } catch (error) {
        if (error.status && error.status !== 404) {
          console.log("error: " + JSON.stringify(error))
        }
        return undefined
      }
    }
  }

  async set(name, value) {
    // Retry on update conflicts: concurrent set() calls on the same key can
    // read the same _rev and race on put, yielding a 409. Re-read and retry.
    const id = this.docId(name)
    // A user-scoped key with nobody signed in has nowhere to go. Writing it unscoped is what
    // this change exists to stop, so drop it rather than leave it for the next user to read.
    if (!id) { return }
    for (let attempt = 0; attempt < 5; attempt++) {
      let variable: any = { _id: id }
      try {
        variable = await this.db.get(id)
      } catch (error) {
        // 404 is a first write. Anything else means we cannot tell what is stored: say so.
        if (!error || error.status !== 404) { throw error }
      }
      try {
        await this.db.put({
          ...variable,
          value
        })
        return
      } catch (err) {
        if (err && err.status === 409) {
          // Lost the race — loop to fetch the latest _rev and try again.
          continue
        }
        throw err
      }
    }
    throw new Error(`VariableService.set: '${name}' still conflicted after 5 attempts`)
  }

}
