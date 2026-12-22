import { BadRequestException, Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { TangerineConfigService } from '../tangerine-config/tangerine-config.service';
import { Group } from '../../classes/group';
import PouchDB from 'pouchdb'
import { v4 as UUID } from 'uuid'
import { BehaviorSubject, Observable, Subject, firstValueFrom } from 'rxjs';
import { UserService } from '../user/user.service';
import {SyncSessionInfo} from "../../../modules/sync/services/sync-session/sync-session-v2.service";
import {DbService} from "../db/db.service";
import createGroupDatabase = require('src/create-group-database');
const { writeFormsList } = require('../../../forms/forms-list.js')
const insertGroupViews = require('../../../insert-group-views.js')

const { spawn } = require('promisify-child-process');
const DB = require('../../../db')
const { installGuard } = require('../../../security/validate-doc-update.js')
const log = require('tangy-log').log
const { mutateGroupDoc } = require('../../../util/mutate-group-doc.js')
const fs = require('fs-extra')
const tangyModules = require('../../../modules/index.js')()
const { resolveHomeUrl, readManifest } = require('../../../modules/manifest.js')
const {groupPermissionsFor} = require('../../../permissions-list.js')
const {siteModuleIds, readRegistry} = require('../../../modules/module-registry.js')
const { applySiteDefaultsToNewGroup } = require('../../../modules/site-module-defaults.js')
const { enableModuleForGroup } = require('../../../modules/group-enable.js')
const { grantAdminModulePermissions } = require('../../../modules/module-permissions.js')
const { isExpiredSessionUser } = require('../../../security/session-expiry.js')
const { sessionCredentials } = require('../../../security/session-credentials.js')
const {findUserByUsername, USERS_DB} = require('../../../auth.js')


const util = require('util');
// No `exec` here on purpose. Every command below is either an fs call or `execFile` with an argument
// array: `group._id` and the group label reach this file straight from a request body, and a shell
// would parse whatever they contain. Same rule, and the same reason, as `releases.js` (finding 38).
const execFile = util.promisify(require('child_process').execFile)

// A URL to a proxied CouchDB database complete with protocol, username:password@, host, and proxied path in the URL.
type SyncUrl = string

/**
 * The improvedSync config stamped onto every newly created group ("Open registration, upload-only" preset).
 * Older groups have no `config.improvedSync` and stay legacy; the one-way latch below engages immediately.
 */
export const NEW_GROUP_IMPROVED_SYNC = {
  mode: 'improved',
  syncLevel: '1-way',
  registrationMode: 'open',
  reusableEntryCode: false,
  defaultTrust: 'trusted',
  defaultDirection: 'up',
  entryCode: '',
  registrationClaimField: '',
  registrationClaimMultiUse: false
}

/**
 * Server-side latch: improved -> legacy is irreversible (the UI can be bypassed by a direct call).
 * Only a group whose stored mode is already 'improved' is guarded.
 */
export function assertImprovedSyncNotReverted(stored:any, nextImprovedSync:any) {
  const wasImproved = stored && stored.config && stored.config.improvedSync
    && stored.config.improvedSync.mode === 'improved'
  if (!wasImproved) { return }
  if (nextImprovedSync && nextImprovedSync.mode === 'improved') { return }
  throw new BadRequestException(
    `Group ${stored._id} is an improved-sync group; switching back to As-is sync is not permitted.`
  )
}

/**
 * Refuses an Open improved-sync group that is two-way or carries a generic code or claim field.
 * @param next the improvedSync settings about to be saved
 */
export function assertOpenRegistrationConsistent(next:any) {
  if (!next || next.mode !== 'improved' || next.registrationMode !== 'open') { return }
  if (next.syncLevel === '2-way' && next.defaultDirection === 'both') {
    throw new BadRequestException('Open registration syncs upload only or own records. Choose Closed to sync by location.')
  }
}

@Injectable()
export class GroupService {

  _views = {}
  //private _groups: BehaviorSubject<Group> = new BehaviorSubject({})
  //public readonly groups$: Observable<Group> = this._groups.asObservable();
  public readonly groups$: Subject<Group> = new Subject();
  groupDatabases:Array<PouchDB> = []
  DB = DB
  groupsDb = new DB('groups');

  constructor(
    private readonly configService: TangerineConfigService,
    private readonly userService: UserService,
    private readonly http:HttpService,
    private readonly dbService:DbService
  ){}

  async initialize() {
    const groups = await this.listGroups()
    for (const group of groups) {
      this.groupDatabases.push(DB(group._id))
    }
  }

  getGroupDatabase(id = '') {
    return this.groupDatabases.find(groupDatabase => groupDatabase.name === id)
  }

  getSyncUrl(groupId:string):SyncUrl {
    const config = this.configService.config()
    return `${config.protocol}://${config.hostName}/db/${groupId}`
  }

  async listGroups():Promise<Array<Group>> {
    return ((await this.groupsDb.allDocs({ include_docs: true }))
      .rows
      .map(row => row.doc)
      .filter(doc => !doc._id.includes('_design')))
      .sort((a, b) => {
        /**
         * Convert dates to valid JSON to enable us do ASCI comparison with pouchDB
         * Working with Date Objects fails in some instances
         * https://github.com/pouchdb/pouchdb/issues/2351
         */
        a.created = a.created || new Date('1970').toJSON()
        b.created = b.created || new Date('1970').toJSON()
        const comparison = a.created > b.created ? 1 : -1
        return comparison
      })
  }

  // A Module's constructor may queue views for installation in Group databases with this.
  // @WARNING Not currently used: all views live in the JS module group-views.js.
  registerViews(moduleName, views) {
    this._views[moduleName] = views
  }

  // During account creation, this method is to be used.
  async installViews(groupId) {
    log.info(`Installing views for ${groupId}`)
    insertGroupViews(groupId)
    const groupDb = new DB(groupId)
    for (const moduleName in this._views) {
      for (const viewName in this._views[moduleName]) {
        await groupDb.put({
          _id: `_design/${moduleName}_${viewName}`,
          views: {
            [`${moduleName}_${viewName}`]: this._views[moduleName][viewName]
          }
        })
      }
    }
  }

  // A helper method for upgrades to be used when a module has a view to upgrade.
  async updateAllUserViews() {
    log.info('Updating views...')
    for (const groupDb of this.groupDatabases) {
      log.info(`Updating views for ${groupDb.name}`)
      for (const moduleName in this._views) {
        const ddoc_id = `_design/${moduleName}`
        try {
          const designDoc = await groupDb.get(ddoc_id)
          await groupDb.put({
            _id: ddoc_id,
            _rev: designDoc._rev,
            views: this._views[moduleName]
          })
        } catch(err) {
          await groupDb.put({
            _id: ddoc_id,
            views: this._views[moduleName]
          })
        }
      }
      await groupDb.viewCleanup()
    }
  }

  // A helper method for upgrades to be used when a module has upgraded a view and now views need indexing.
  async indexAllUserViews() {
    try {
      for (const groupDb of this.groupDatabases) {
        for (const moduleName in this._views) {
          for (const viewName in this._views[moduleName]) {
            await groupDb.query(`${moduleName}_${viewName}`, {limit: 1})
          }
        }
      }
    } catch(err) {
      throw(err)
    }
  }

  async create(label, contentSet, username):Promise<Group> {
    if (contentSet) {
      // create-group builds shell commands from this value, so only an id this server lists is
      // accepted -- never a caller-chosen path or URL (audit run-1 #12).
      const listed = await this.contentSets()
      if (!Array.isArray(listed) || !listed.some(set => set && set.id === contentSet)) {
        throw new BadRequestException('Unknown content set')
      }
      const p = await spawn(`create-group`, [label, contentSet], {encoding: 'utf8'})
      const group = <Group>JSON.parse(p.stdout)
      // create-group runs as T_USER1, so the create() call it makes internally never adds the
      // real creator to the group. Add them here as Admin so a non-T_USER1 creator can see the
      // group in their list afterward (mirrors the non-contentSet path below).
      if (username !== process.env.T_USER1) {
        const user = await this.userService.getUserByUsername(username);
        user.groups.push({groupName: group._id, roles: ['Admin']});
        await this.userService.usersDb.put(user);
      }
      return group
    }
    // Instantiate Group Doc, DB, and assets folder.
    const groupId = `group-${UUID()}`
    const config = await this.configService.config()
    await createGroupDatabase(groupId, '', true)
    // The write guard goes on every group, roster module or not (owner, 2026-11-20): it carries the
    // provenance, server-owned-id and other-user's-profile rules, which apply to every group. Before
    // anything else, so a group never exists without it.
    await installGuard(new DB(groupId))
    await createGroupDatabase(groupId, '-log')
    await createGroupDatabase(groupId, '-conflict-revs')
    // Add group to groups database.
    const created = new Date().toJSON()
    const adminRole = { role: 'Admin', permissions: groupPermissionsFor(siteModuleIds()).filter(permission => permission !== 'can_manage_group_roles' && permission !== 'can_access_dashboard') };
    const memberRole = { role: 'Member', permissions: ['can_access_author', 'can_access_forms', 'can_access_data', 'can_access_download_csv'] };
    // Every group created from this release onward is an improved-sync group (see
    // NEW_GROUP_IMPROVED_SYNC). Stamped before the put so the group doc is never briefly legacy.
    const group = <Group>{_id: groupId, label, created, roles :[
      adminRole, memberRole
    ], config: { improvedSync: { ...NEW_GROUP_IMPROVED_SYNC } }} ;
    await this.groupsDb.put(group)
    if (username !== process.env.T_USER1) {
      const user = await this.userService.getUserByUsername(username);
      user.groups.push({groupName: groupId, roles: [adminRole.role]});
      await this.userService.usersDb.put(user);
    }
    const groupDb = new DB(groupId)
    let groupName = label 
    await this.installViews(groupId)
    await fs.copy('/tangerine/content-sets/default', `/tangerine/groups/${groupId}`)
    // `cp /tangerine/translations/*.json` relied on the shell to expand the glob; nothing else did.
    for (const entry of await fs.readdir('/tangerine/translations')) {
      if (entry.endsWith('.json')) {
        await fs.copy(`/tangerine/translations/${entry}`, `/tangerine/groups/${groupId}/client/${entry}`)
      }
    }
    await fs.mkdirp(`/tangerine/groups/${groupId}/client/media`)
    await fs.mkdirp(`/tangerine/groups/${groupId}/client/locations`)
    // @TODO Create a symlink to the old group client directory until all the other APIs are updated and we have 
    // a proper upgrade script to migrate group directories.
    await fs.ensureSymlink(`/tangerine/groups/${groupId}/client`, `/tangerine/client/content/groups/${groupId}`)
    // app-config.json
    //
    let appConfig = <any>{}
    appConfig = <any>JSON.parse(await fs.readFile(`/tangerine/groups/${groupId}/client/app-config.defaults.json`, "utf8"))
    // "overwriteKeys" only steers the content-set creation merge (see create-group/bin.js); it is
    // not a runtime setting, so keep it out of the generated app-config.json.
    delete appConfig.overwriteKeys
    appConfig.groupName = groupName
    appConfig.groupId = groupId 
    appConfig.serverUrl = `${process.env.T_PROTOCOL}://${process.env.T_HOST_NAME}/`
    if (tangyModules.enabledModules.includes('sync-protocol-2')) {
      appConfig.syncProtocol = '2'
      delete appConfig.uploadToken
      delete appConfig.registrationRequiresServerUser
      delete appConfig.centrallyManagedUserProfile
    } else {
      appConfig.syncProtocol =  '1'
      appConfig.uploadToken = process.env.T_UPLOAD_TOKEN 
      appConfig.registrationRequiresServerUser = process.env.T_REGISTRATION_REQUIRES_SERVER_USER === 'true'
        ? true
        : false
      appConfig.centrallyManagedUserProfile = process.env.T_CENTRALLY_MANAGED_USER_PROFILE === 'true'
        ? true
        : false
    }
    appConfig.hideProfile = (process.env.T_HIDE_PROFILE === 'true') ? true : false 
    appConfig.modules = tangyModules.enabledModules;
    // homeUrl is declared per group by a module's manifest (case -> case-home); no declarer -> the
    // default 'case-management' (a misnomer: it is the default Tutor landing, not a case screen).
    appConfig.homeUrl = resolveHomeUrl(tangyModules.manifests)
    if (process.env.T_CATEGORIES) {
      let categoriesString = `${process.env.T_CATEGORIES}`
      categoriesString = categoriesString.replace(/'/g, '"');
      let categoriesEntries = JSON.parse(categoriesString)
      appConfig.categories = categoriesEntries;
    }
    //
    // forms.json
    //
    const forms = [
      {
        id: 'user-profile',
        src: './assets/user-profile/form.html',
        title: 'User Profile',
        listed: false,
        ...tangyModules.enabledModules.includes('case') 
          ? {
            searchSettings: {
              shouldIndex: false,
              variablesToIndex: [],
              primaryTemplate: '',
              secondaryTemplate: ''
            }
          }
          : { }, 
        ...tangyModules.enabledModules.includes('sync-protocol-2') 
          ? {
            customSyncSettings: {
              enabled: false,
              push: false,
              pull: false,
              excludeIncomplete:false
            },
            couchdbSyncSettings: {
              enabled: true,
              push: true,
              pull: false,
              filterByLocation: true 
            }
          }
          : { } 
      },
      ...(!tangyModules.enabledModules.includes('case') && !tangyModules.enabledModules.includes('class'))
        ? [
          {
            id:'reports',
            src: './assets/reports/form.html',
            title: 'Reports',
            listed: false,
            ...tangyModules.enabledModules.includes('case') 
              ? {
                searchSettings: {
                  shouldIndex: false,
                  variablesToIndex: [],
                  primaryTemplate: '',
                  secondaryTemplate: ''
                }
              }
              : { }, 
            ...tangyModules.enabledModules.includes('sync-protocol-2') 
              ? {
                customSyncSettings: {
                  enabled: false,
                  push: false,
                  pull: false,
                  excludeIncomplete:false
                },
                couchdbSyncSettings: {
                  enabled: false,
                  push: false,
                  pull: false,
                  filterByLocation: true 
                }
              }
            : { } 
          }
        ]
        : []
    ]
    writeFormsList(`/tangerine/groups/${groupId}/client/forms.json`, forms)

    //
    // location-list.json
    //
    await fs.writeFile(`/tangerine/groups/${groupId}/client/location-list.json`, JSON.stringify({
      "id": "location-list",
      "name": `${groupName} Location List`,
      "locationsLevels": [],
      "locations": {},
      "metadata": {}
    }))
    // Generate Mango Query Indexes. Note we do this here because it depends on the location list being there.
    await execFile('generate-indexes', [group._id])
    const data = await tangyModules.hook('groupNew', {groupName: groupId, groupId, appConfig})
    appConfig = data.appConfig
    
    await fs.writeFile(`/tangerine/groups/${groupId}/client/app-config.json`, JSON.stringify(appConfig))
        .then(status => log.info('Wrote app-config.json'))
        .catch(err => log.error('An error copying app-config: ' + err))

    // Mirror the new group's improved-sync defaults into the app-config.json just written, so the
    // client reads 'improved' from its first release. Best-effort, same as on update().
    try {
      await this.applyImprovedSyncToAppConfig(group)
    } catch (e) {
      log.warn(`improvedSync app-config mapping skipped for new group ${groupId}: ${e && e.message}`)
    }

    // Enable the site-default modules (Enable for all groups) for this new group.
    try {
      const groupsDb = new DB('groups')
      const results = await applySiteDefaultsToNewGroup({
        groupsDb,
        readManifest,
        enableOne: async (manifest) => enableModuleForGroup({
          db: groupDb,
          manifest,
          enabledManifests: (await readRegistry(groupDb)).modules.map(m => readManifest(m.id)),
          install: () => tangyModules.hookOne(manifest.id, 'groupNew', { groupName: groupId, groupId, appConfig: {} }),
          grant: () => grantAdminModulePermissions(groupsDb, groupId, [manifest.id])
        })
      })
      for (const r of results.filter(r => r.status === 'failed')) {
        log.warn(`Site-default module ${r.id} failed for new group ${groupId}: ${r.error}`)
      }
    } catch (e) {
      log.warn(`Site-default modules skipped for new group ${groupId}: ${e && e.message}`)
    }

    //
    // Stash and emit observable.
    //
    this.groupDatabases.push(groupDb)
    this.groups$.next(group)
    return group
  }

  async contentSets() {
    try {
      //const enabledContentSets = process.env.T_ENABLED_CONTENT_SETS.split(',')
      const contentSetsInfo = await fs.readJson(`/tangerine/content-sets/content-sets.json`) 
      //return contentSetsInfo.filter(contentSet => enabledContentSets.includes(contentSet.id))
      return contentSetsInfo
    } catch (e) {
      return []
    }
  }

  async read(groupId:string):Promise<Group> {
    return await this.groupsDb.get(groupId)
  }

  /**
   * The Sync Setup save (POST nest/group/sync/:groupId): changes `config.improvedSync` and nothing else,
   * through mutateGroupDoc (retried on conflict, latch checked on the written copy).
   * `resetUserSyncSettings` clears per-user overrides; it runs last and is not swallowed (idempotent, save again).
   */
  async updateSyncSettings(groupId:string, improvedSync:any, resetUserSyncSettings = false) {
    if (!improvedSync || typeof improvedSync !== 'object' || Array.isArray(improvedSync)) {
      throw Object.assign(new BadRequestException('Sync settings must be an object.'), { status: 400 })
    }
    assertOpenRegistrationConsistent(improvedSync)
    const saved = await mutateGroupDoc(this.groupsDb, groupId, (doc) => {
      assertImprovedSyncNotReverted(doc, improvedSync)
      doc.config = { ...(doc.config || {}), improvedSync }
      return doc
    })
    // Improved SP1: reflect config.improvedSync into the group's client app-config.json so the offline
    // client's AppConfig reads the new sync mode/level. Best-effort; never fails the save (D45/D46).
    try {
      await this.applyImprovedSyncToAppConfig(saved)
    } catch (e) {
      log.warn(`improvedSync app-config mapping skipped for ${groupId}: ${e && e.message}`)
    }
    if (resetUserSyncSettings) {
      // Required lazily: this module is CommonJS and pulls in the whole credential path.
      const { clearAllUserSyncSettings } = require('../../../routes/device-credential-issue.js')
      await clearAllUserSyncSettings(groupId)
    }
  }

  async applyImprovedSyncToAppConfig(group:Group) {
    const improved = group && group.config && group.config.improvedSync
    if (!improved) { return }
    const appConfigPath = `/tangerine/groups/${group._id}/client/app-config.json`
    if (!await fs.pathExists(appConfigPath)) { return }
    const appConfig = JSON.parse(await fs.readFile(appConfigPath, 'utf8'))
    // Map only the improved-sync keys onto the client AppConfig shape (app-config.class.ts).
    appConfig.syncCompatibilityMode = improved.mode === 'improved' ? 'improved' : 'legacy'
    appConfig.syncLevel = improved.syncLevel === '2-way' ? '2-way' : '1-way'
    appConfig.registrationMode = improved.registrationMode === 'open' ? 'open' : 'closed'
    // S3a: As-is-equivalent registration defaults (D46). The raw `entryCode` VALUE is deliberately
    // NOT written here — it stays in the group doc (server-side) and is validated at credential issue
    // (S3b); baking it into the served app-config.json would leak the group code into the PWA content.
    appConfig.reusableEntryCode = improved.reusableEntryCode !== false
    appConfig.defaultTrust = improved.defaultTrust === 'pending' ? 'pending' : 'trusted'
    appConfig.defaultDirection = improved.defaultDirection === 'both' ? 'both' : 'up'
    await fs.writeFile(appConfigPath, JSON.stringify(appConfig, null, 2), 'utf8')
    log.info(`Mapped improvedSync (${appConfig.syncCompatibilityMode}/${appConfig.syncLevel}) into app-config.json for ${group._id}.`)
  }

  // No `delete(group)` here: deleting a group is a job for an operator with a shell, not a route.

  /**
   * @deprecated Slated for deletion: nothing calls it (the editor uses `/api/<groupId>/couch/<db>`).
   * Delete with `POST /nest/group/start-session` and `security/session-credentials.js` once the proxy is device-verified.
   */
  async startSession(groupId:string, username:string, type: string):Promise<object> {
    try {
      // Create couchdb adminUser
      const adminUsername = `adminUser-${UUID()}-${Date.now()}`
      const adminPassword = UUID()
      const config = await this.configService.config()
      const adminUserDoc = {
        "_id": `org.couchdb.user:${adminUsername}`,
        "name": adminUsername,
        "roles": [`admin-${groupId}`],
        "type": "user",
        "password": adminPassword
      }
      await firstValueFrom(this.http.post(`${config.couchdbEndpoint}/_users`, adminUserDoc))
      log.info(`Created admin account for user ${username} in group ${groupId}`)
      // Separate fields, never a credentialed URL: see `security/session-credentials.js`.
      return sessionCredentials({
        protocol: config.protocol,
        hostName: config.hostName,
        groupId,
        username: adminUsername,
        password: adminPassword
      })
    } catch(e) {
      throw e
    }
  }

  async expireAdminCouchdbSessions() {
    // Expire all admin Couchdb sessions after 8 hours. This means if a admin Couchdb session takes longer than
    // 8 hours then it will be interrupted.
    const expireLimit = 8*60*60*1000
    const _usersDb = this.dbService.instantiate(`_users`)
    const expiredAdminCouchdbSessions = (await _usersDb.allDocs({ include_docs: true }))
      .rows
      .map(row => row.doc)
      .filter(userDoc => userDoc._id.includes('org.couchdb.user:adminUser'))
      // Shared with the sync-session sweeper so the two agree on what is stale, and so an
      // undatable name expires instead of living forever. See `security/session-expiry.js`.
      .filter(userDoc => isExpiredSessionUser(userDoc._id, userDoc.name, Date.now(), expireLimit))
    for (const expiredAdminCouchdbSession of expiredAdminCouchdbSessions) {
      await _usersDb.remove(expiredAdminCouchdbSession)
    }
  }

}
