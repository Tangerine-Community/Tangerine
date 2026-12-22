import { Controller, Body, Get, Param, Req, Request, Post } from '@nestjs/common';
import { GroupService } from '../../shared/services/group/group.service';
import { Group } from '../../shared/classes/group';
import { TangerineConfigService } from '../../shared/services/tangerine-config/tangerine-config.service';
import { UserService } from '../../shared/services/user/user.service';
const { publicGroupView } = require('./group-public-view.js');
const { groupNamesOf } = require('../../auth.js');

@Controller('nest/group')
export class GroupController {

  constructor(
    private readonly groupService: GroupService,
    private readonly configService: TangerineConfigService,
    private readonly userService: UserService
  ) { }

  @Post('create')
  async create(@Body('label') label:string, @Body('contentSet') contentSet:string, @Req() request: Request):Promise<Group> {
    return await this.groupService.create(label, contentSet, request['user']['name']);
  }

  // Any signed-in user reaches this (the editor calls it on group entry), so it returns only the
  // allow-listed fields in group-public-view.js. Secret or permission-owned parts have their own routes.
  @Get('read/:groupId')
  async read(@Param('groupId') groupId) {
    return publicGroupView(await this.groupService.read(groupId))
  }

  // The Sync Setup screen's read: the full sync settings, entry code included. Gated on
  // `can_access_configure_sync` in core.module.ts, for the group named in the URL.
  @Get('sync/:groupId')
  async readSyncSettings(@Param('groupId') groupId) {
    const group = await this.groupService.read(groupId)
    return (group && group.config && group.config.improvedSync) || {}
  }

  // The release history screens' read. Each release's buildId is the secret part of its public URL, so
  // the history belongs to whoever may release: gated on `can_access_releases` in core.module.ts.
  @Get('releases/:groupId')
  async readReleases(@Param('groupId') groupId) {
    const group = await this.groupService.read(groupId)
    return (group && (group as any).releases) || []
  }

  // Sync Setup save: takes only `config.improvedSync`; the rest of the group is kept as stored.
  // Gated on `can_access_configure_sync`; `resetUserSyncSettings` clears per-user overrides only on a literal `true`.
  @Post('sync/:groupId')
  async updateSyncSettings(@Param('groupId') groupId, @Body('improvedSync') improvedSync, @Body('resetUserSyncSettings') resetUserSyncSettings) {
    await this.groupService.updateSyncSettings(groupId, improvedSync, resetUserSyncSettings === true)
    return 'success'
  }

  @Get('list')
  async list(@Request() request):Promise<Array<Group>> {
    const groups = await this.groupService.listGroups()
    if (request.user && request.user.name === this.configService.config().userOneUsername) {
      return groups.map(publicGroupView)
    } else {
      const memberOf = new Set(groupNamesOf(await this.userService.getUserByUsername(request.user.name)))
      return groups.filter(group => memberOf.has(group._id)).map(publicGroupView)
    }
  }

  @Get('content-sets')
  async contentSets() {
    return await this.groupService.contentSets()
  }

  /**
   * @deprecated SLATED FOR DELETION alongside `GroupService.startSession()`. No client calls this:
   * the editor now reaches CouchDB through `/api/<groupId>/couch/<db>`.
   * See `docs/security/sync-security.md`.
   */
  @Post('start-session')
  async startSession(@Body('group') group, @Body('username') username, @Body('type') type) {
    console.log("started session for group: " + group + " username: " + username)
    let dbUrlWithCredentials = await this.groupService.startSession(group, username, type)
    // return {username:'admin', password: 'password'}
    return dbUrlWithCredentials
  }

}
