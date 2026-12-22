import { _TRANSLATE } from 'src/app/shared/translation-marker';
import { VariableService } from './../../shared/_services/variable.service';
import { LockBoxService } from './../../shared/_services/lock-box.service';
import { Loc } from 'tangy-form/util/loc.js';
import { Device } from './../classes/device.class';
import { AppConfigService } from './../../shared/_services/app-config.service';
import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import {AppConfig} from '../../shared/_classes/app-config.class';
import {ReplicationStatus} from "../../sync/classes/replication-status.class";
import {UserService} from "../../shared/_services/user.service";
const bcrypt = window['dcodeIO'].bcrypt

export interface AppInfo {
  encryptionLevel:string
  serverUrl:string
  groupName:string
  deviceId:string
  groupId:string
  buildChannel:string
  tangerineVersion:string
  buildId:string
  assignedLocation:string
  versionTag:string
}

@Injectable({
  providedIn: 'root'
})
export class DeviceService {

  device:Device
  username:string
  password:string
  rawBuildChannel:string
  buildId:string
  tangerineVersion:string
  versionTag:string
  appInfo:AppInfo

  constructor(
    private httpClient:HttpClient,
    private variableService:VariableService,
    private lockBoxService:LockBoxService,
    private appConfigService:AppConfigService
  ) {
  }

  /**
   * True for a developer's browser, not a tablet. `hostname === 'localhost'` alone is not enough:
   * the cordova-android 13 WebView also serves from `https://localhost`, so check `isCordovaApp`.
   */
  private isLocalDev():boolean {
    return window.location.hostname === 'localhost' && !window['isCordovaApp']
  }

  async install() {
    // ?
  }

  async initialize() {
    const appConfig = await this.appConfigService.getAppConfig()
    // Skip these asset fetches only in `ng serve` local dev: on localhost and not the Cordova app,
    // whose bundled build metadata must be read.
    const isLocalDev = this.isLocalDev()
    const buildId = !isLocalDev ? await this.getBuildId() : 'localhost'
    const buildChannel = !isLocalDev ? await this.getBuildChannel() : 'localhost'
    const device = await this.getDevice()
    const locationList = await this.appConfigService.getLocationList();
    const flatLocationList = Loc.flatten(locationList)
    const encryptionLevel = (window['isCordovaApp'] && window['sqlCipherRunning'])
      ? _TRANSLATE('in-app')
      : 'OS'
    let assignedLocation
    try {
      assignedLocation = device && device.assignedLocation && device.assignedLocation.value && Array.isArray(device.assignedLocation.value)
        ? device.assignedLocation.value.map(value => ` ${value.level}: ${flatLocationList.locations.find(node => node.id === value.value).label}`).join(', ')
        : 'N/A'
    } catch (e) {
      // This may be a restored backup in an APK with a different app-config.json. Use the device's assignedLocation.
      assignedLocation = device && device.assignedLocation && device.assignedLocation.value && Array.isArray(device.assignedLocation.value)
        ? device.assignedLocation.value.map(value => ` ${value.level}: Restored-${value.value}`).join(', ')
        : 'N/A'
    }
    const tangerineVersion = !isLocalDev ? await this.getTangerineVersion() : 'localhost'
    const versionTag = !isLocalDev ? await this.getVersionTag() : 'localhost'
    this.appInfo = <AppInfo>{
      serverUrl: appConfig.serverUrl,
      groupName: appConfig.groupName,
      groupId: appConfig.groupId,
      encryptionLevel,
      tangerineVersion,
      buildChannel,
      buildId,
      deviceId: device._id,
      assignedLocation,
      versionTag
    }
  }

  async getRemoteDeviceInfo(id, token):Promise<Device> {
    const appConfig = await this.appConfigService.getAppConfig()
    const device = <Device>await this
      .httpClient
      .get(`${appConfig.serverUrl}group-device-public/read/${appConfig.groupId}/${id}/${token}`).toPromise()
    return device
  }

  async register(id, token, isTest = false):Promise<Device> {
    const appConfig = await this.appConfigService.getAppConfig()
    let device:Device
    if (isTest) {
      // Pick a location out of the location list.
      const locationList = await this.appConfigService.getLocationList()
      const flatLocationList = Loc.flatten(locationList)
      const pickedLocation = [...flatLocationList.locationsLevels]
        // Pick any first node at the bottom of the tree, work our way up into an array of location nodes.
        .reverse()
        .reduce((locationArray, level, i) => {
          return [
            i === 0
              ? flatLocationList.locations.find(node => node.level === level)
              : flatLocationList.locations.find(node => node.id === locationArray[0].parent),
            ...locationArray
          ]
        }, [])    
        // Transform the array of location nodes into a location object where the keys are the level and the values are the node IDs.
        .reduce((location, node) => {
          return {
            ...location,
            [node.level]: node.id
          }
        }, {})
      // @TODO Assign a location.
      device = <Device>{
        _id: id,
        token,
        key: 'test',
        assignedLocation: pickedLocation,
        syncLocations: [pickedLocation]
      }
    } else {
      device = <Device>await this
        .httpClient
        .get(`${appConfig.serverUrl}group-device-public/register/${appConfig.groupId}/${id}/${token}`).toPromise()
    }
    await this.variableService.set('tangerine-device-is-registered', true)
    return device
  }

  async isRegistered() {
    return await this.variableService.get('tangerine-device-is-registered')
  }

  async getDevice():Promise<Device> {
    // A registered device answers first; the localhost sandbox shortcut is last, since the APK
    // serves from `https://localhost` too (see the dev-browser check above).
    try {
      const locker = this.lockBoxService.getOpenLockBox()
      const device = locker && locker.contents && locker.contents.device
      if (device && device._id) {
        this.device = device
        return this.device
      }
    } catch (e) { /* no lock box open yet -- fall through */ }
    // Improved sync has no lock box: use the per-install UUID under `improved-device-id`, read directly
    // (injecting ImprovedCredentialService closes a DeviceService/UserService cycle).
    // Keep every field except `_id` from the sandbox shape: `key` encrypts the shared user database.
    const sandboxShape = {
      collection: 'Device',
      token: 'token1',
      key: 'test',
      version: 'sandbox',
      claimed: true,
      syncLocations: []
    }
    // This read must not reject: `sync.service.ts` awaits `getDevice()` with no catch, and the
    // variables database can be unopened on a cold boot.
    let improvedDeviceId
    try { improvedDeviceId = await this.variableService.get('improved-device-id') } catch (e) { }
    if (improvedDeviceId) {
      this.device = <Device>{ ...sandboxShape, _id: improvedDeviceId }
      return this.device
    }
    // An unregistered APK reports NOTHING rather than borrowing the fleet-wide fake: a wrong identity is
    // worse than an absent one, because nothing downstream can tell it from a real one.
    if (this.isLocalDev()) {
      return <Device>{ ...sandboxShape, _id: 'device1' }
    }
    return new Device()
  }

  async didUpdate(deviceId = '', deviceToken = '', status:ReplicationStatus):Promise<any> {
    const appConfig = await this.appConfigService.getAppConfig()
    const version = await this.getBuildId()
    if (!deviceId || !deviceToken) {
      const device = await this.getDevice()
      deviceId = device._id
      deviceToken = device.token
    }
    
    // await this
    //   .httpClient
    //   .get(`${appConfig.serverUrl}group-device-public/did-update/${appConfig.groupId}/${deviceId}/${deviceToken}/${version}`).toPromise()
    console.log("Sending sync status with update.")
    await this
      .httpClient
      .post(`${appConfig.serverUrl}group-device-public/did-update-status/${appConfig.groupId}/${deviceId}/${deviceToken}/${version}`, {
        status: status
      }).toPromise()
    
  }

  async didSync(status):Promise<any> {
    const appConfig = await this.appConfigService.getAppConfig()
    const device = await this.getDevice()
    const version = await this.getBuildId()
    // Best-effort telemetry. In improved mode device._id can be absent, and a `.../undefined/...`
    // URL 500s server-side, so skip the report when there is no device id.
    if (!device || !device._id) {
      return
    }
    if (status) {
      console.log("Sending sync status.")
      await this
        .httpClient
        .post(`${appConfig.serverUrl}group-device-public/did-sync-status/${appConfig.groupId}/${device._id}/${device.token}/${version}`, {
            status: status
          }).toPromise()
    } else {
      await this
        .httpClient
        .get(`${appConfig.serverUrl}group-device-public/did-sync/${appConfig.groupId}/${device._id}/${device.token}/${version}`).toPromise()
    }
    
  }

  async didSyncError(error):Promise<any> {
    const appConfig = await this.appConfigService.getAppConfig()
    const device = await this.getDevice()
    const version = await this.getBuildId()
    await this
      .httpClient
      .get(`${appConfig.serverUrl}group-device-public/did-sync-error/${appConfig.groupId}/${device._id}/${device.token}/${version}/${error}`).toPromise()
  }

  getAppInfo() {
    return this.appInfo
  }

  async getTangerineVersion() {
    try {
      this.tangerineVersion = this.tangerineVersion ? this.tangerineVersion : await this.httpClient.get('./assets/tangerine-version', {responseType: 'text'}).toPromise();
      return this.tangerineVersion.replace(/\n$/, '');
    } catch (e) {
      return 'N/A';
    }
  }

  async getBuildId() {
    try {
      this.buildId = this.buildId ? this.buildId : await this.httpClient.get('./assets/tangerine-build-id', {responseType: 'text'}).toPromise();
      return this.buildId.replace(/\n$/, '');
    } catch (e) {
      return 'N/A';
    }
  }

  async getBuildChannel() {
    try {
      this.rawBuildChannel = this.rawBuildChannel ? this.rawBuildChannel : await this.httpClient.get('./assets/tangerine-build-channel', {responseType: 'text'}).toPromise()
      return this.rawBuildChannel.includes('prod')
        ? 'live'
        : this.rawBuildChannel.includes('qa')
          ? 'test'
          : 'unknown'
    } catch (e) {
      return 'N/A'
    }
  }

  async getVersionTag() {
    try {
      this.versionTag = this.versionTag ? this.versionTag : await this.httpClient.get('./assets/tangerine-version-tag', {responseType: 'text'}).toPromise()
      return this.versionTag.replace(/\n$/, '');
    } catch (e) {
      return 'N/A'
    }
  }

}
