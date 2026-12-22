import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { GroupDevice } from '../classes/group-device.class';

@Injectable({
  providedIn: 'root'
})
export class GroupDevicesService {

  constructor(
    private httpClient:HttpClient
  ) { }

  async list(groupId:string) {
    return <Array<GroupDevice>>await this.httpClient.get(`/group-device-manage/list/${groupId}`).toPromise()
  }

  async getDevice(groupId:string, deviceId:string) {
    return <GroupDevice>await this.httpClient.get(`/group-device-manage/read/${groupId}/${deviceId}`).toPromise()
  }

  async updateDevice(groupId, device) {
    return <GroupDevice>await this.httpClient.post(`/group-device-manage/update/${groupId}`, {device}).toPromise()
  }

  async deleteDevice(groupId:string, deviceId:string) {
    return <GroupDevice>await this.httpClient.post(`/group-device-manage/delete/${groupId}/${deviceId}`, {}).toPromise()
  }

  async resetDevice(groupId:string, deviceId:string) {
    return <GroupDevice>await this.httpClient.post(`/group-device-manage/reset/${groupId}/${deviceId}`, {}).toPromise()
  }

  async createDevice(groupId) {
    const device = new GroupDevice()
    return <GroupDevice>await this.httpClient.post(`/group-device-manage/create/${groupId}`, {body: {
      deviceData: device
    }}).toPromise()
  }

  /**
   * Admin device lock via /app/:groupId/device/:deviceId/lock; scope 'device' (default) or 'user' + userProfileId.
   * policy 'drainThenLock' (default) grants one final push-only drain; 'immediate' cuts off now.
   */
  async lockDevice(groupId:string, deviceId:string, opts:{ scope?:string, userProfileId?:string, policy?:string } = {}) {
    return await this.httpClient.post(`/app/${groupId}/device/${deviceId}/lock`, {
      scope: opts.scope || 'device',
      userProfileId: opts.userProfileId,
      policy: opts.policy || 'drainThenLock'
    }).toPromise()
  }

  async unlockDevice(groupId:string, deviceId:string) {
    return await this.httpClient.post(`/app/${groupId}/device/${deviceId}/unlock`, {}).toPromise()
  }

  /**
   * Improved SP1 (D50, step 3 UI) — the focused improved-device inventory listing: each device's
   * inventory (android/app/browser/webview) + its authorized users with trust.
   */
  async listImprovedDevices(groupId:string):Promise<Array<any>> {
    return <Array<any>>await this.httpClient.get(`/app/${groupId}/improved-devices`).toPromise()
  }


  /**
   * Users with no device document, so `listImprovedDevices` never returns them; lets trust and scope be set before their tablet asks.
   * Answers the first `limit` by username; `total` is the real count and `truncated` says there are more.
   */
  async listUnassignedUsers(groupId:string):Promise<{ users:Array<any>, total:number, limit:number, truncated:boolean }> {
    const res:any = await this.httpClient.get(`/app/${groupId}/improved-devices/unassigned-users`).toPromise()
    return {
      users: (res && Array.isArray(res.users)) ? res.users : [],
      total: (res && res.total) || 0,
      limit: (res && res.limit) || 0,
      truncated: !!(res && res.truncated)
    }
  }
  /**
   * Set a user's trust; the server writes the server-only trust store and mirrors it into device bindings.
   * `deviceId` (the row confirmed) admits that device once, else the tablet stays refused with `sign_in_required`.
   */
  async setUserTrust(groupId:string, userProfileId:string, trustState:'trusted'|'unconfirmed'|'locked'|'blocked', deviceId?:string, syncScope?:any[]) {
    const body:any = { trustState }
    if (deviceId) { body.deviceId = deviceId }
    // ADR-125 D1: an approval carries the scope the approver was shown; the server writes it first.
    if (syncScope) { body.syncScope = syncScope }
    return await this.httpClient.post(`/app/${groupId}/user/${userProfileId}/trust`, body).toPromise()
  }

  /**
   * Read a user's AUTHORITATIVE trust from the server-only store (not the client-writable profile).
   * The server lazily migrates any legacy profile-stamped value, so this is correct even for users
   * whose trust predates the store. Returns 'trusted' | 'unconfirmed' | 'blocked'.
   */
  async getUserTrust(groupId:string, userProfileId:string):Promise<'trusted'|'unconfirmed'|'locked'|'blocked'> {
    const res:any = await this.httpClient.get(`/app/${groupId}/user/${userProfileId}/trust`).toPromise()
    return (res && res.trustState) || 'unconfirmed'
  }

  /**
   * Read a user's AUTHORITATIVE sync scope from the server-only store (not the client-writable
   * profile, whose syncScope can be shadowed by a client push). The server lazily migrates any
   * legacy profile-stamped scope, so this is correct even for scope that predates the store.
   */
  async getUserSync(groupId:string, userProfileId:string):Promise<{ syncScope:Array<any>, syncCreatedByMe:boolean, openGroup:boolean }> {
    const res:any = await this.httpClient.get(`/app/${groupId}/user/${userProfileId}/sync-scope`).toPromise()
    return {
      syncScope: (res && Array.isArray(res.syncScope)) ? res.syncScope : [],
      syncCreatedByMe: !(res && res.syncCreatedByMe === false),
      openGroup: !!(res && res.openGroup === true)
    }
  }

  /**
   * Admin scope activation: write a user's sync scope to the server-only store (client-proof; no
   * profile conflict). The client picks it up as DELIVERED scope on its next credential issue.
   */
  async setUserSync(groupId:string, userProfileId:string, syncScope:Array<any>, syncCreatedByMe?:boolean) {
    // `undefined` is a THIRD state, not a missing argument: JSON.stringify drops the key, the server
    // leaves whatever the trust doc already says, and the user stays on the group posture. Passing a
    // boolean is a per-user override that outranks the posture from then on.
    return await this.httpClient.post(`/app/${groupId}/user/${userProfileId}/sync-scope`, { syncScope, syncCreatedByMe }).toPromise()
  }


  /**
   * S3d Door B — read a user's personal registration-token state from the SERVER-ONLY store (never
   * the client-replicated profile). The server lazily migrates any legacy profile-stamped token and
   * strips it from the profile, so this is correct even for tokens minted before the store move.
   */
  async getPersonalToken(groupId:string, userProfileId:string):Promise<{ token:string, active:boolean, reusable:boolean, revoked:boolean }> {
    const res:any = await this.httpClient.get(`/app/${groupId}/user/${userProfileId}/registration-token`).toPromise()
    return {
      token: (res && res.token) || '',
      active: !!(res && res.active),
      reusable: !!(res && res.reusable),
      revoked: !!(res && res.revoked)
    }
  }

  /**
   * S3d Door B — mint/re-mint the personal QR token. The value is generated SERVER-SIDE and stored in
   * the server-only store; the editor only renders the returned token as a QR. `reusable` = the same
   * QR registers more than one device (never consumed); once-only (default) burns after first use.
   */
  async mintPersonalToken(groupId:string, userProfileId:string, reusable:boolean):Promise<{ token:string, active:boolean, reusable:boolean }> {
    const res:any = await this.httpClient.post(`/app/${groupId}/user/${userProfileId}/registration-token/mint`, { reusable }).toPromise()
    return { token: (res && res.token) || '', active: !!(res && res.active), reusable: !!(res && res.reusable) }
  }

  /** S3d Door B — revoke the personal QR (hard kill for everyone; re-mint to reissue). */
  async revokePersonalToken(groupId:string, userProfileId:string) {
    return await this.httpClient.post(`/app/${groupId}/user/${userProfileId}/registration-token/revoke`, {}).toPromise()
  }

  /**
   * S3e (D66) — read the central tablet-login account bound to this profile (server-side
   * `{groupId}-accounts` store; the password hash is never returned). `exists:false` when none is
   * provisioned. The account authenticates a first online login but grants ZERO rights on its own.
   */
  async getAccount(groupId:string, userProfileId:string):Promise<{ exists:boolean, username?:string, active?:boolean, mustChangePassword?:boolean, hasPassword?:boolean }> {
    const res:any = await this.httpClient.get(`/app/${groupId}/user/${userProfileId}/account`).toPromise()
    return res || { exists: false }
  }

  /** S3e (D66) — admin creates/replaces the central tablet-login account (username + initial password; force-change-on-first-login). */
  async createAccount(groupId:string, userProfileId:string, username:string, password:string) {
    return await this.httpClient.post(`/app/${groupId}/user/${userProfileId}/account`, { username, password }).toPromise()
  }

  /** S3e (D67a) — admin triggers a password reset (force-change; optional temporary password). */
  async resetAccount(groupId:string, userProfileId:string, password?:string) {
    return await this.httpClient.post(`/app/${groupId}/user/${userProfileId}/account/reset`, password ? { password } : {}).toPromise()
  }


}
