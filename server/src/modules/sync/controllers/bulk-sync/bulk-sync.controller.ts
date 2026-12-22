import {Controller, Get, Param} from '@nestjs/common';
import {SyncSessionService} from "../../services/sync-session/sync-session.service";
import {GroupDeviceService} from "../../../../shared/services/group-device/group-device.service";
import {BulkSyncService} from "../../services/bulk-sync/bulk-sync.service";
import {AxiosResponse} from "axios";
const log = require('tangy-log').log

/**
 * @deprecated Do not build on this; orphaned and slated for removal.
 * @security `GET /bulk-sync/start` mints a whole-group `syncUser-<uuid>` CouchDB account on a bare token match.
 */
@Controller('bulk-sync')
export class BulkSyncController {

  constructor(
    private readonly syncSessionService:SyncSessionService,
    private readonly groupDeviceService:GroupDeviceService,
    private readonly bulkSyncService:BulkSyncService
  ) { }

  @Get ('start/:groupId/:deviceId/:deviceToken')
  async start(@Param('groupId') groupId:string, @Param('deviceId') deviceId:string, @Param('deviceToken') deviceToken:string) {
    try {
      if (await this.groupDeviceService.tokenDoesMatch(groupId, deviceId, deviceToken)) {
        const tokenUrl = await this.syncSessionService.start(groupId, deviceId)
        const params = tokenUrl.split('/')
        // return `${config.protocol}://${syncUsername}:${syncPassword}@${config.hostName}/db/${groupId}`
        const baseUrl = params[2]
        const baseUrlParams = baseUrl.split('@')
        // console.log("baseUrlParams: " + baseUrlParams)
        const syncCredentials = baseUrlParams[0].split(':')
        // @security never log these. They are a live CouchDB username and password, and process
        // logs are shipped, tailed and kept far longer than any credential should be.
        const syncUsername = syncCredentials[0]
        const syncPassword = syncCredentials[1]
        let metadataFile
        try {
          metadataFile = await this.bulkSyncService.dump(groupId, deviceId, syncUsername, syncPassword)
        } catch (e) {
          console.log("Error: " + e)
        }
        // console.log("look out, here it comes: dumpfile: " + JSON.stringify(dumpFile))
        return metadataFile
      } else {
        console.log(`Permission Denied: Device ${deviceId} used incorrect token to start sync session.`)
      }
    } catch (err) {
      log.error(`Error in sync-session/start with groupId: ${groupId} deviceId: ${deviceId}`)
      console.log(err)
    }
  }
  
  @Get ('getDbDump/:groupId/:deviceId/:deviceToken/:locationIdentifier')
  async getDbDump(@Param('groupId') groupId:string, @Param('deviceId') deviceId:string, @Param('deviceToken') deviceToken:string, @Param('locationIdentifier') locationIdentifier:string) {
    try {
      if (await this.groupDeviceService.tokenDoesMatch(groupId, deviceId, deviceToken)) {
        let dumpFile
        try {
          dumpFile = await this.bulkSyncService.getDbDump(groupId, locationIdentifier)
        } catch (e) {
          console.log("Error: " + e)
        }
        // console.log("look out, here it comes: dumpfile: " + JSON.stringify(dumpFile))
        return dumpFile
      } else {
        console.log(`Permission Denied: Device ${deviceId} used incorrect token to start sync session.`)
      }
    } catch (err) {
      log.error(`Error in sync-session/start with groupId: ${groupId} deviceId: ${deviceId}`)
      console.log(err)
    }
  }
}
