import { TangyFormsInfoService } from './../../tangy-forms/tangy-forms-info-service';
import { createSearchIndex } from './create-search-index';
import {HttpClient} from "@angular/common/http";

const SHARED_USER_DATABASE_NAME = 'shared-user-database';
import { DeviceService } from './../../device/services/device.service';
import { Subject } from 'rxjs';
import { Device } from 'src/app/device/classes/device.class';
import { LockBoxService } from './lock-box.service';
import { UserAccount } from './../_classes/user-account.class';
import { UserDatabase } from './../_classes/user-database.class';
import { Injectable, Inject } from '@angular/core';
import { AppConfigService } from './app-config.service';
import { TangyFormResponseModel } from 'tangy-form/tangy-form-response-model.js';
import { UserSignup } from '../_classes/user-signup.class';
import { updates } from '../../core/update/update/updates';
import { DEFAULT_USER_DOCS } from '../_tokens/default-user-docs.token';
import { AppConfig } from '../_classes/app-config.class';
import { LockBoxContents } from '../_classes/lock-box-contents.class';
import { DB } from '../_factories/db.factory';
import {VariableService} from "./variable.service";
import { canonicalJson } from '../../../../../shared/util/canonical-json';

export type UserRole = string

/** The local calendar date, YYYY-MM-DD: the unit of the daily login. */
export function localDay(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Daily login: the day of the last real login. Not secret, so localStorage on every platform.
const LOGIN_DAY_KEY = 'currentUserLoginDay'

/**
 * Compares each field of the shipped doc, except _rev, with the same field of the stored doc.
 * @param stored the doc read from the user database
 * @param shipped the default doc in the app code
 * @returns true when every compared field is equal
 */
function sameDesignDoc(stored: any, shipped: any): boolean {
  return Object.keys(shipped)
    .filter(key => key !== '_rev')
    .every(key => canonicalJson(stored[key]) === canonicalJson(shipped[key]))
}

@Injectable()
export class UserService {

  userData = {};
  usersDb = DB('users');
  userDatabases: Array<UserDatabase> = []
  config: AppConfig
  _currentUser = ''
  _initialized = false
  profile:TangyFormResponseModel
  roles:Array<string>
  sharedUserDatabase;
  public userLoggedIn$:Subject<UserAccount> = new Subject()
  public userLoggedOut$:Subject<UserAccount> = new Subject()
  public userShouldResetPassword$: any;
  private _userShouldResetPassword: boolean;
  window:any;
  bcrypt = window['dcodeIO'].bcrypt


  constructor(
    @Inject(DEFAULT_USER_DOCS) private readonly defaultUserDocs:[any],
    private lockBoxService:LockBoxService,
    private deviceService:DeviceService,
    private appConfigService: AppConfigService,
    private http: HttpClient,
    private readonly formsInfoService:TangyFormsInfoService,
    private variableService:VariableService
  ) {
    this.window = window;
  }

  async initialize() {
    this.config = await this.appConfigService.getAppConfig()
    if (this.isLoggedIn()) {
      // Daily login: the first start of a new day asks for the password again, so a tablet left
      // logged in does not hand yesterday's session (and its private data) to whoever picks it up.
      if (this.isSessionFromAnotherDay()) {
        await this.logout(true)
      } else {
        await this.setCurrentUser(this.getCurrentUser())
      }
    }
  }

  recordLoginDay() {
    localStorage.setItem(LOGIN_DAY_KEY, localDay())
  }

  /** True when the session was not opened today. A session with no recorded day (an older build) counts. */
  isSessionFromAnotherDay(): boolean {
    return localStorage.getItem(LOGIN_DAY_KEY) !== localDay()
  }

  async reinstallSharedUserDatabase(device) {
    const sharedUserDatabase = await this.getUserDatabase()
    await sharedUserDatabase.db.destroy()
    await this.installSharedUserDatabase(device)
  }

  async installSharedUserDatabase(device) {
    this.sharedUserDatabase = new UserDatabase('shared-user-database', 'install', device.key, device._id, true)
    const formsInfo = await this.formsInfoService.getFormsInfo()

    let customSearchJs = ''
    try {
      customSearchJs = await this.http.get('./assets/custom-search.js', {responseType: 'text'}).toPromise()
    } catch (err) {
      // No custom-search.js, no problem.
    }

    await createSearchIndex(this.sharedUserDatabase, formsInfo, customSearchJs)
    await this.installDefaultUserDocs(this.sharedUserDatabase)
    // install any extra views
    try {
      let queryJs = await this.http.get('./assets/queries.js', {responseType: 'text'}).toPromise()
        let queries;
        eval(`queries = ${queryJs}`)
        for (const query of queries) {
          let doc = {
            _id: '_design/' + query.id,
            version: query.version,
            views: {
              [query.id]: {
                ...typeof query.view === 'string'? {"map": query.view.toString()}: {
                  ...query.view.map? {"map": query.view.map.toString()}: {},
                  ...query.view.reduce? {"reduce": query.view.reduce.toString()}: {}
                },
              }
            }
          }
          await this.sharedUserDatabase.put(doc)
        }
    } catch (e) {
      console.warn('./assets/queries.js failed to install. Only worry about this if you are using queries.js.')
      console.error(e)
    }
    await this.variableService.set('atUpdateIndex', updates.length - 1);
  }

  async installSharedUserDatabaseOnly(device) {
    this.sharedUserDatabase = new UserDatabase('shared-user-database', 'install', device.key, device._id, true)
    await this.installDefaultUserDocs(this.sharedUserDatabase)
    await this.sharedUserDatabase.put({
      _id: 'info',
      atUpdateIndex: updates.length - 1
    })
  }

  async uninstall() {
    const device = await this.getDevice()
    const userAccounts = await this.getAllUserAccounts()
    for (const userAccount of userAccounts) {
      const userDb = await this.getUserDatabase(userAccount.username)
      await userDb.destroy()
    }
    const sharedUserDatabase = new UserDatabase('shared-user-database', 'install', device.key, 'install', true)
    await sharedUserDatabase.destroy()
    await this.usersDb.destroy()
  }

  //
  // User Database
  //

  async createUserDatabase(username:string, userId:string):Promise<UserDatabase> {
    const device = await this.getDevice()
    const userDb = new UserDatabase(username, userId, device.key, device._id)
    // Awaited: this used to be fire-and-forget, so a caller could query a view on a
    // brand-new database before its design docs had been written.
    await this.installDefaultUserDocs(userDb)
    const formsInfo = await this.formsInfoService.getFormsInfo()

    let customSearchJs = ''
    try {
      customSearchJs = await this.http.get('./assets/custom-search.js', {responseType: 'text'}).toPromise()
    } catch (err) {
      // No custom-search.js, no problem.
    }

    await createSearchIndex(userDb, formsInfo, customSearchJs)
    this.userDatabases.push(userDb)
    return userDb
  }

  async getUserDatabase(username = ''):Promise<UserDatabase> {
    if (username === '' && !this.isLoggedIn()) {
      throw new Error('UserService.getUserDatabase was called but no one is logged in.')
    }
    const userAccount = username === ''
      ? await this.getUserAccount(this.getCurrentUser())
      : await this.getUserAccount(username)
    const appConfig = await this.appConfigService.getAppConfig()
    const deviceInfo = await this.deviceService.getAppInfo()
    // The records DB is named by the IMMUTABLE storage id (`_id`), never the mutable `username`
    // alias — so a rename (which only edits `username`) never moves the DB. For legacy accounts
    // `_id === username`, so this is behavior-identical.
    if (appConfig.syncProtocol === '2') {
      const device = await this.deviceService.getDevice()
      return new UserDatabase(userAccount._id, userAccount.userUUID, device.key, device._id, true, deviceInfo.buildId, deviceInfo.buildChannel, deviceInfo.groupId, appConfig.attachHistoryToDocs)
    } else {
      const appInfo = await this.deviceService.getAppInfo()
      if (appInfo) {
        // 4th arg is the device id, stamped on every record; 3rd stays '' (encryption key, this path is unencrypted).
        return new UserDatabase(userAccount._id, userAccount.userUUID, '', appInfo?.deviceId || '', false, appInfo?.buildId, appInfo?.buildChannel, appInfo?.groupId, appConfig.attachHistoryToDocs)
      } else {
        return null
      }
    }
  }

  getUsersDatabase() {
    return this.usersDb
  }

  //
  // Database helpers
  //

  // During account creation, this method is to be used.
  async installDefaultUserDocs(userDb) {
    console.log('Installing default user docs...')
    for (const moduleDocs of this.defaultUserDocs) {
      for (const doc of moduleDocs) {
        try {
          await userDb.put(doc)
        } catch (e) {
          console.log(e)
        }
      }
    }
  }

  /**
   * Update-step entry point: writes the default design docs that differ from the app code.
   * @param accountId the account whose database is updated
   */
  async updateDefaultUserDocs(accountId) {
    console.log(`Updating default user docs for ${accountId}`)
    await this.refreshChangedDefaultUserDocs(accountId)
  }

  /**
   * Writes each default design doc whose stored copy differs from the one in the app code.
   * @param accountId the account whose database is checked
   */
  async refreshChangedDefaultUserDocs(accountId) {
    const userDb = await this.getUserDatabase(accountId)
    for (const moduleDocs of this.defaultUserDocs) {
      for (const doc of moduleDocs) {
        let stored = null
        try { stored = await userDb.get(doc._id) } catch (e) { stored = null }
        if (stored) {
          if (sameDesignDoc(stored, doc)) { continue }
          const { _rev: shippedRev, ...shipped } = doc
          await userDb.put({ ...shipped, _rev: stored._rev })
        } else {
          await userDb.put(doc)
        }
      }
    }
  }

  async updateAllDefaultUserDocs() {
    const userAccounts = await this.getAllUserAccounts()
    for (const userAccount of userAccounts) {
      await this.updateDefaultUserDocs(userAccount._id)
    }
  }

  async indexUserViews(accountId) {
    const userDb = await this.getUserDatabase(accountId)
    try {
      for (const moduleDocs of this.defaultUserDocs) {
        for (const doc of moduleDocs) {
          if (Object.keys(doc.views).length > 0) {
            for (let viewName of Object.keys(doc.views)) {
              await userDb.query(`${doc._id.replace('_design/', '')}/${viewName}`)
            }
          }
        }
      }
    } catch(err) {
      alert('An error occurred updating the database.')
      throw(err)
    }
  }

  async indexAllUserViews() {
    const userAccounts = await this.getAllUserAccounts()
    for (const userAccount of userAccounts) {
      await this.indexUserViews(userAccount._id)
    }
  }

  //
  // Accounts
  //

  async createAdmin(password:string, lockBoxContents:LockBoxContents):Promise<UserAccount> {
    // Open the admin's lockBox, copy it, and stash it in the new user's lockBox.
    const userProfile = new TangyFormResponseModel({form:{id:'user-profile'}})
    const appInfo = await this.deviceService.getAppInfo()
    userProfile['groupId'] = appInfo.groupId
    userProfile.items = [
      {
        id: 'item1',
        inputs: [
          {
            name: 'roles',
            value: [{name: 'admin', value: 'on'}]
          },
          {
            name: 'first_name',
            value: 'Admin of Device'
          },
          {
            name: 'last_name',
            value: `Device ID: ${lockBoxContents.device._id}`
          },
          {
            name: 'location',
            value: Object
              .getOwnPropertyNames(lockBoxContents.device.assignedLocation)
              .map(propName => { 
                return { 
                  level: propName,
                  value: lockBoxContents.device.assignedLocation[propName]
                }
              })
          }
        ]
      }
    ]
    const userAccount = new UserAccount({
      _id: 'admin',
      password: this.hashValue(password),
      securityQuestionResponse: this.hashValue(password),
      userUUID: userProfile._id,
      initialProfileComplete: true
    })
    await this.usersDb.post(userAccount)
    let userDb = new UserDatabase('admin', userAccount.userUUID, lockBoxContents.device.key, lockBoxContents.device._id, true)
    await userDb.put(userProfile)
    await this.lockBoxService.fillLockBox('admin', password, lockBoxContents)
    return userAccount
  }

  async getDevice():Promise<Device> {
    try {
      const lockBox = this.lockBoxService.getOpenLockBox(this.getCurrentUser())
      return lockBox.contents.device
    } catch (e) {
      return new Device()
    }
  }

  getRoles(username = ''):Array<UserRole> {
    if (this.profile.items[0] && this.profile.items[0].inputs) {
      const rolesInput = this.profile.items[0].inputs.find(input => input.name === 'roles')
      return rolesInput
        ? rolesInput.value.reduce((roles, option) => {
            return option.value === 'on'
              ? [...roles, option.name]
              : roles
          }, [])
        : [] 
    } else {
      return []
    }
  }

  async create(userSignup:UserSignup):Promise<UserAccount> {
    let userAccount:UserAccount
    if (this.config.syncProtocol === '2') {
      // Open the admin's lockBox, copy it, and stash it in the new user's lockBox.
      await this.lockBoxService.openLockBox('admin', userSignup.adminPassword)
      let adminLockBox
      try {
        adminLockBox = this.lockBoxService.getOpenLockBox('admin');
      } catch (e) {
        throw new Error(e)
      }
      this.lockBoxService.closeLockBox('admin')
      const userLockBoxContents = <LockBoxContents>{...adminLockBox.contents}
      await this.lockBoxService.fillLockBox(userSignup.username, userSignup.password, userLockBoxContents)
      const device = adminLockBox.contents.device
      const userProfile = new TangyFormResponseModel({
        form:{
          id:'user-profile'
        },
        items: [
          {
            id: 'item1',
            inputs: [
              {
                name: 'role',
                value: 'dataCollector'
              }
            ]
          }
        ]
      })
      userAccount = new UserAccount({
        _id: userSignup.username,
        password: this.hashValue(userSignup.password),
        securityQuestionResponse: this.hashValue(userSignup.securityQuestionResponse),
        userUUID: userProfile._id,
        initialProfileComplete: false
      })
      // Write the account row last: a throw after it would leave the username claimed with no database or profile.
      const userDb = new UserDatabase(userSignup.username, userAccount.userUUID, device.key, device._id, true)
      await userDb.put(userProfile)
      await this.usersDb.post(userAccount)
    } else {
      const passwordOptional = this.config.noPassword && this.config.syncCompatibilityMode !== 'improved'
      if (!userSignup.password && !passwordOptional) { throw new Error('A password is required') }
      const userProfile = new TangyFormResponseModel({form:{id:'user-profile'}})
      userProfile.items.push({id: 'item1',
        inputs: []
      })
      userAccount = new UserAccount({
        _id: userSignup.username,
        username: userSignup.username,
        // Optional email alias — stored only when provided; never used to name a database.
        ...(userSignup.email ? { email: userSignup.email } : {}),
        // The group whose app made this account. Every group's PWA shares this browser's account
        // list, so sign-in checks it (`belongsToAnotherGroup`).
        ...(this.config && this.config.groupId ? { groupId: this.config.groupId } : {}),
        password: this.hashValue(userSignup.password),
        securityQuestionResponse: this.hashValue(userSignup.securityQuestionResponse),
        userUUID: userProfile._id,
        initialProfileComplete: false
      })
      // Account row last (see above). Name the records DB by the immutable `_id`, as getUserDatabase does, so an alias rename never orphans it.
      const userDb = await this.createUserDatabase(userAccount._id, userAccount.userUUID)
      await this.variableService.set('atUpdateIndex', updates.length - 1);
      await userDb.put(userProfile)
      await this.usersDb.post(userAccount)
    }
    return userAccount
  }

  async getUserAccount(username?: string):Promise<UserAccount> {
    // Resolve a login IDENTIFIER (username alias, email alias, or the raw storage id) to its account.
    // `doc._id === username` is also the backwards-compat path for upgrades from v3.1.0 and covers a
    // caller that passes the storage id directly. `doc.email` lets email act as a login alias.
    const doc = (await this.usersDb.allDocs({include_docs: true}))
      .rows
      .map(row => row.doc)
      .find(doc => doc.username === username || doc._id === username || (doc.email && doc.email === username))
    return new UserAccount(doc)
  }

  async saveUserAccount(userAccount:UserAccount):Promise<UserAccount> {
    await this.usersDb.put(userAccount)
    return await this.usersDb.get(userAccount._id)
  }

  /**
   * Blocks a teacher from signing in again: `remove` deletes the local account, otherwise the password and
   * security answer are replaced with hashes of random values. Absent account = no-op.
   */
  async closeLocalAccount(username: string, opts: { remove: boolean }):Promise<void> {
    const doc: any = (await this.usersDb.allDocs({include_docs: true}))
      .rows
      .map(row => row.doc)
      .find(d => d && (d.username === username || d._id === username))
    if (!doc) { return }
    if (opts.remove) {
      await this.usersDb.remove(doc)
      return
    }
    await this.scrambleLocalAccount(doc, 'blockedLocally')
  }

  /**
   * Locks a teacher out offline while keeping the account and records: hashes become hashes of random values.
   * Unlock goes through sign-in on this device, where `changeUserPassword` sets the hash and drops the marker.
   */
  async lockLocalAccount(username: string):Promise<void> {
    const doc: any = (await this.usersDb.allDocs({include_docs: true}))
      .rows
      .map(row => row.doc)
      .find(d => d && (d.username === username || d._id === username))
    if (!doc) { return }
    await this.scrambleLocalAccount(doc, 'lockedLocally')
  }

  async isLockedLocally(username: string):Promise<boolean> {
    const doc: any = (await this.usersDb.allDocs({include_docs: true}))
      .rows
      .map(row => row.doc)
      .find(d => d && (d.username === username || d._id === username))
    return !!(doc && doc.lockedLocally === true)
  }

  private async scrambleLocalAccount(doc: any, marker: 'blockedLocally' | 'lockedLocally'):Promise<void> {
    const random = () => `${Date.now()}-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
    await this.usersDb.put({ ...doc, password: this.hashValue(random()), securityQuestionResponse: this.hashValue(random()), [marker]: true })
  }

  async getAllUserAccounts():Promise<Array<UserAccount>> {
    return (await this.usersDb.allDocs({include_docs: true}))
      .rows
      .map(row => <UserAccount>row.doc)
  }

  async getUserAccountById(userId?: string):Promise<UserAccount> {
    return <UserAccount>(await this.usersDb.allDocs({include_docs: true}))
      .rows
      .map(row => row.doc)
      .find(doc => doc.userUUID === userId)
  }

  async getUserProfile(username?: string) {
    username = username
      ? username
      : this.getCurrentUser()
    const userAccount = <UserAccount>await this.getUserAccount(username)
    const userDb = await this.getUserDatabase(username)
    const userProfile = new TangyFormResponseModel(await userDb.get(userAccount.userUUID))
    return userProfile
  }

  /**
   * Does this user have a readable user-profile doc? False means a half-logged-in session:
   * callers must refuse entry or force re-login.
   */
  async hasProfile(username?: string): Promise<boolean> {
    username = username ? username : this.getCurrentUser()
    if (!username) { return false }
    try {
      const userAccount = <UserAccount>await this.getUserAccount(username)
      if (!userAccount || !userAccount.userUUID) { return false }
      const userDb = await this.getUserDatabase(username)
      await userDb.get(userAccount.userUUID)
      return true
    } catch (e) {
      return false
    }
  }

  async getUserLocation(username?: string) {
    const userProfile = username
      ? await this.getUserProfile(username)
      : await this.getUserProfile();
    return userProfile.inputs.find(input => input.name === 'location')
  }

  async getUserLocations(username?: string) {
    const userProfile = username ? await this.getUserProfile(username) : await this.getUserProfile();
    return userProfile.inputs.reduce((locationIds, input) => {
      if (input.tagName === 'TANGY-LOCATION' && input.value && input.value.length > 0) {
        // Collect a unique list of the last entries selected.
        return Array.from(new Set([...locationIds, input.value[input.value.length-1].value]).values())
      } else {
        return locationIds
      }
    }, [])
  }

  async doesUserExist(username):Promise<boolean> {
    return (await this.usersDb.allDocs({include_docs:true}))
      .rows
      .map(row => row.doc.username)
      .includes(username)
  }

  /**
   * Is this name already used on this device, ignoring case (the server lowercases usernames)?
   * For names about to be created; `doesUserExist` stays exact-match because login needs the typed spelling.
   */
  async isUsernameTaken(username):Promise<boolean> {
    const wanted = String(username === undefined || username === null ? '' : username).trim().toLowerCase()
    if (!wanted) { return false }
    return (await this.usersDb.allDocs({include_docs:true}))
      .rows
      .map(row => String((row.doc && row.doc.username) || '').trim().toLowerCase())
      .includes(wanted)
  }

  /**
   * Adopts a pre-created server profile as this user's profile (claim registration), called right after `create()`.
   * Seeds it with `bulkDocs({ new_edits:false })` so the `_rev` lineage matches the server and first sync has no conflict.
   */
  async adoptProfile(username: string, serverProfile: any): Promise<void> {
    const userDb = await this.getUserDatabase(username)
    const account = await this.getUserAccount(username)
    const oldUuid = account.userUUID
    // 1. Seed the server profile keeping its _rev (replication idiom → no conflict on first pull).
    await userDb.db.bulkDocs([serverProfile], { new_edits: false })
    // 2. Drop the auto-created empty profile if it had a different id.
    if (oldUuid && oldUuid !== serverProfile._id) {
      try { const old = await userDb.get(oldUuid); await userDb.db.remove(old) } catch (e) { /* already gone */ }
    }
    // 3. Point the account at the adopted profile id (getUserProfile reads userUUID). The adopted
    //    profile is already admin-filled, so mark it complete to skip the profile-completion prompt.
    account.userUUID = serverProfile._id
    account.initialProfileComplete = true
    await this.saveUserAccount(account)
  }

  /**
   * Moves this user's local profile to `profileId` (the id the server account points to) and points the account at it.
   * @param username the local account
   * @param profileId the server account's userProfileId
   */
  async rekeyProfile(username: string, profileId: string): Promise<void> {
    const account = await this.getUserAccount(username)
    if (!profileId || account.userUUID === profileId) { return }
    const userDb = await this.getUserDatabase(username)
    const old = await userDb.get(account.userUUID)
    const { _rev, ...profile } = old
    await userDb.put({ ...profile, _id: profileId })
    await userDb.db.remove(old)
    account.userUUID = profileId
    await this.saveUserAccount(account)
  }

  /**
   * Renames a login alias by editing only `username` (storage is keyed by the immutable `_id`); refreshes the session if logged in.
   * @returns the updated account
   */
  async renameUsername(currentAlias: string, newAlias: string): Promise<UserAccount> {
    const account = await this.getUserAccount(currentAlias)
    if (!account || !account._id) { throw new Error('renameUsername: no account for ' + currentAlias) }
    account.username = newAlias
    await this.saveUserAccount(account)
    // Keep the live session consistent if we just renamed the logged-in user. setCurrentUser reloads
    // the profile via getUserProfile()→getUserAccount(newAlias), which resolves the same storage id.
    if (this.getCurrentUser() === currentAlias) {
      await this.setCurrentUser(newAlias)
      window['username'] = newAlias
      // Re-emit the login event so shell/UI bound to it (e.g. app.component's "Welcome <name>"
      // greeting and the pending-sync count, set once on login) pick up the new alias without a
      // reload. Without this the banner kept showing the pre-rename username.
      this.userLoggedIn$.next(await this.getUserAccount(newAlias))
    }
    return await this.getUserAccount(account._id)
  }

  async getAllUsers() {
    return ((await this.usersDb.allDocs({ include_docs: true }))
      .rows
      .map(row => row.doc)
      .filter(doc => !doc['_id'].includes('_design')))
  }

  async getUsernames() {
    const response = await this.getAllUsers();
    return response
      .filter(user => user.hasOwnProperty('username'))
      .map(user => user.username);
  }

  async changeUserPassword(user, adminPassword) {
    if (this.config.syncProtocol === '2') {
      await this.lockBoxService.openLockBox('admin', adminPassword)
      let adminLockBox
      try {
        adminLockBox = this.lockBoxService.getOpenLockBox('admin');
      } catch (e) {
        throw new Error(e)
      }
      this.lockBoxService.closeLockBox('admin')
      const userLockBoxContents = <LockBoxContents>{...adminLockBox.contents}
      await this.lockBoxService.fillLockBox(user.username, user.password, userLockBoxContents)
      const userAccount = await this.getUserAccount(user.username)
      userAccount.password = this.hashValue(user.password)
      await this.saveUserAccount(<UserAccount>{ ...userAccount, initialProfileComplete:true })
      return true;
    } else {
      const password = this.hashValue(user.newPassword);
      try {
        const result = await this.usersDb.find({ selector: { username: user.username } });
        if (result.docs.length > 0) {
          return await this.usersDb.upsert(result.docs[0]._id, (doc) => {
            doc.password = password;
            // A new local password ends a local lock (only the server-verified sign-in reaches here
            // for a locked account; its security answer is scrambled too).
            delete doc.lockedLocally;
            return doc;
          });
        }
      } catch (error) {
        console.error(error);
        return false;
      }
    }
  }

  hashValue(value) {
    const salt = this.bcrypt.genSaltSync(10);
    return this.bcrypt.hashSync(value, salt);
  }

  /**
   * Was this local account made by another group's app (all groups share one origin)?
   * Judged only by the account's `groupId` stamp; older unstamped accounts are admitted.
   */
  async belongsToAnotherGroup(username: string): Promise<boolean> {
    const appConfig: any = await this.appConfigService.getAppConfig()
    const here = appConfig && appConfig.groupId
    if (!here) { return false }
    const account: any = (await this.usersDb.allDocs({include_docs: true}))
      .rows
      .map(row => row.doc)
      .find(doc => doc && (doc.username === username || doc._id === username || (doc.email && doc.email === username)))
    if (!account) { return false }
    // Only the account's own stamp counts. An older, unstamped account is admitted: its profile's
    // groupId can name an old site's group after the group moved, and judging by it locked teachers out.
    const owner = account.groupId
    return !!owner && owner !== here
  }

  async login(username: string, password: string) {
    if (await this.doesUserExist(username) && await this.confirmPassword(username, password) && !(await this.belongsToAnotherGroup(username))) {
      const appConfig = await this.appConfigService.getAppConfig()
      if (appConfig.syncProtocol === '2') {
        await this.lockBoxService.openLockBox(username, password)
      }
      const userAccount = await this.getUserAccount(username)
      await this.setCurrentUser(userAccount.username)
      await this.variableService.set('class-curriculumId', null)
      await this.variableService.set('class-currentItemId', null)
      this.recordLoginDay()
      try {
        await this.refreshChangedDefaultUserDocs(username)
      } catch (e) {
        console.log('Refreshing changed views failed', e)
      }
      await this.deviceService.initialize()
      // Make globals available for form developers.
      window['userDb'] = await this.getUserDatabase(username)
      window['username'] = this.getCurrentUser()
      window['userProfile'] = await this.getUserProfile()
      window['userRoles'] = this.getRoles()
      window['userId'] = window['userProfile']._id
      this.userLoggedIn$.next(userAccount)
      return true
    } else {;
      return false
    }
  }

  async resetPassword(user, adminPassword) {
    const userExists = await this.doesUserExist(user.username);
    const doesAnswerMatch = await this.confirmSecurityQuestion(user);
    if (
      userExists &&
      doesAnswerMatch &&
      (await this.changeUserPassword(user, adminPassword))
    ) {
      await this.login(user.username, user.password)
      return true;
    } else {
      return false;
    }
  }

  async confirmPassword(username, password):Promise<boolean> {
    const userAccount = await this.getUserAccount(username)
    return this.bcrypt.compareSync(password, userAccount.password)
      ? true
      : false
  }

  async confirmSecurityQuestion(user):Promise<boolean> {
    const userAccount = await this.getUserAccount(user.username)
    return this.bcrypt.compareSync(user.securityQuestionResponse, userAccount.securityQuestionResponse)
      ? true
      : false
  }

  async logout(skipReload = false) {
    const appConfig = await this.appConfigService.getAppConfig()
    const username = this.getCurrentUser()
    if (window['isCordovaApp'] && appConfig.syncProtocol === '2') {
      await this.lockBoxService.closeLockBox(username)
      try {
        const db = window['sqlitePlugin'].openDatabase({name: 'shared-user-database', location: 'default', androidDatabaseImplementation: 2});
        db.close()
      } catch(e) {
      }
      try {
        const db = window['sqlitePlugin'].openDatabase({name: 'shared-user-database-index', location: 'default', androidDatabaseImplementation: 2});
        db.close()
      } catch(e) {
      }
    }
    this.setCurrentUser('');
    this.getUserAccount(username)
      .then((userAccount) => this.userLoggedOut$.next(userAccount))
    // TODO test on upgrades - pathing may have changed.
    // skipReload: callers mid-update (updateApp) clear the session for security but drive
    // their own reload to the freshly-installed app, so suppress this navigation.
    if (!skipReload && window['isCordovaApp'] && appConfig.syncProtocol === '2') {
      window.location.href = window.location.protocol + '//' + window.location.pathname + 'index.html'
    }
  }

  isLoggedIn() {
    return this.getCurrentUser() ? true : false
  }

  /**
   *  if developing locally, pull current user from the cache...
   */
  getCurrentUser():string {
    if (window.location.hostname.includes('tunnelto') || window.location.hostname.includes('ngrok') || window.location.hostname.includes('localhost')) {
      return localStorage.getItem('currentUser')
    } else {
      return this._currentUser
    }


    // return window.location.hostname === 'localhost'
    //   ? localStorage.getItem('currentUser')
    //   : this._currentUser
  }

  async setCurrentUser(username):Promise<string> {
    // Outside local dev the session lives in memory, so a reload logs out rather than leaving a login with no lockbox access.
    if (window.location.hostname.includes('tunnelto') || window.location.hostname.includes('ngrok') || window.location.hostname.includes('localhost')) {
      localStorage.setItem('currentUser', username)
    } else {
      this._currentUser = username
    }
    window['currentUser'] = username
    // The identity is set before the profile loads, so if the profile fails roll back to logged-out and rethrow.
    try {
      this.profile = username ? await this.getUserProfile() : null
    } catch (e) {
      if (window.location.hostname.includes('tunnelto') || window.location.hostname.includes('ngrok') || window.location.hostname.includes('localhost')) {
        localStorage.setItem('currentUser', '')
      } else {
        this._currentUser = ''
      }
      window['currentUser'] = ''
      this.profile = null
      throw e
    }
    this.roles = this.profile ? this.getRoles() : []
    return username
  }

  async getSharedDBDocCount() {
    const device = await this.getDevice()
    const db = DB(SHARED_USER_DATABASE_NAME, device.key)
    db.info().then(info => console.log(info.doc_count))
  }

}
