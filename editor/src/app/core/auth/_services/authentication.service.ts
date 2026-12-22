import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { UserService } from './user.service';
import { Subject } from 'rxjs';
import { jwtDecode as jwt_decode } from 'jwt-decode';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';
@Injectable()
export class AuthenticationService {
  public currentUserLoggedIn$: any;
  private _currentUserLoggedIn: boolean;
  constructor(private userService: UserService, private http: HttpClient, private errorHandler: TangyErrorHandler) {
    this.currentUserLoggedIn$ = new Subject();
  }
  async login(username: string, password: string) {
    try {
     const data = await this.http.post('/login', {username, password}, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        const token = data.body['data']['token'];
        await this.setTokens(token);
        return true;
      } else {
        return false;
      }
    } catch (error) {
      console.error(error);
      localStorage.removeItem('token');
      localStorage.removeItem('user_id');
      localStorage.removeItem('permissions');
      return false;
    }
  }
  async isLoggedIn():Promise<boolean> {
    // A present identity is no longer enough: the session is only live while the token has not expired.
    // Before this check the UI reported "logged in" with a dead token, so authenticated downloads 401'd
    // ("access denied while logged in") until a manual logout/login. token_exp is stored at login.
    const exp = parseInt(localStorage.getItem('token_exp') || '0', 10);
    const live = !!localStorage.getItem('user_id') && (!exp || Date.now() < exp);
    this._currentUserLoggedIn = live;
    this.currentUserLoggedIn$.next(this._currentUserLoggedIn);
    return this._currentUserLoggedIn;
  }

  async validateSession():Promise<boolean> {
    const status = await this.http.get(`/login/validate/${localStorage.getItem('user_id')}`).toPromise()
    return status['valid']
  }


  async logout() {
    // The session cookie is httpOnly — JS cannot clear it, so ask the server to expire it.
    try { await this.http.post('/logout', {}).toPromise(); } catch (e) { /* logout is idempotent */ }
    localStorage.removeItem('token');
    localStorage.removeItem('user_id');
    localStorage.removeItem('password');
    localStorage.removeItem('permissions');
    localStorage.removeItem('token_exp');
    document.cookie = "Authorization=;max-age=-1;path=/";
    this._currentUserLoggedIn = false;
    this.currentUserLoggedIn$.next(this._currentUserLoggedIn);
  }

  async extendUserSession() {
    const username = localStorage.getItem('user_id');
    try {
      const data = await this.http.post('/extendSession', {username}, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        const token = data.body['data']['token'];
        await this.setTokens(token);
        return true;
      }
    } catch (error) {
      console.log(error);
      // An outage (503) or no network (0) is not a refusal: the session may still be live, so keep it
      // and say so. The expiry check logs out on its own if the token does run out.
      if (error && (error.status === 503 || error.status === 0)) {
        this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
        return false;
      }
    }
    // A refused extend means the session is already dead (usually: the prompt came after the token
    // expired, while the laptop slept). Keeping the UI "logged in" is what made the next CSV download
    // land on the server's "Permission denied" page. Go to the login screen instead.
    await this.logout();
    return false;
  }

  /**
   * For plain-link downloads (CSV files), which no route guard sees: on an expired session, stop the
   * navigation and log out (the app then shows the login screen) rather than send a dead cookie.
   * Synchronous so `preventDefault` still works inside the click handler.
   */
  guardDownload(event: Event): boolean {
    const exp = parseInt(localStorage.getItem('token_exp') || '0', 10);
    if (!!localStorage.getItem('user_id') && (!exp || Date.now() < exp)) {
      return true;
    }
    event.preventDefault();
    this.logout();
    return false;
  }

  async setTokens(token) {
    // The session credential is an httpOnly cookie set by the server; JS keeps only the
    // non-secret identity, permissions and expiry.
    const jwtData = jwt_decode<{ username: string; permissions: any; exp?: number }>(token);
    localStorage.removeItem('token');
    localStorage.setItem('user_id', jwtData.username);
    localStorage.setItem('permissions', JSON.stringify(jwtData.permissions));
    if (jwtData.exp) { localStorage.setItem('token_exp', String(jwtData.exp * 1000)); }
    const user = await this.userService.getMyUser();
    window['userProfile'] = user;
    window['userId'] = user._id;
    window['username'] = jwtData.username;
  }
  async getPermissionsList() {
    try {
      const data = await this.http.get('/permissionsList', {observe: 'response'}).toPromise();
      if (data.status === 200) {
        return data.body;
      }
    } catch (error) {
      console.error(error);
      return {groupPermissions: [], sitewidePermissions: []}
    }
  }
  // The group permissions this group's role editor offers: the platform's own plus those of the
  // modules the group runs (owner 2026-11-24).
  async getGroupPermissionsList(groupId) {
    try {
      const data = await this.http.get(`/api/${groupId}/modules/permissions`, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        return data.body;
      }
    } catch (error) {
      console.error(error);
      return {groupPermissions: []}
    }
  }
  async getSitewidePermissionsByUsername(username) {
    try {
      const data = await this.http.get(`/sitewidePermissionsByUsername/${username}`, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        return data.body;
      }
    } catch (error) {
      console.error(error);
      return {groupPermissions:[], sitewidePermissions:[]}
    }
  }

  async getUserGroupPermissionsByGroupName(groupName) {
    try {
      const data = await this.http.get(`/users/groupPermissionsByGroupName/${groupName}`, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        const token = data.body['data']['token'];
        await this.setTokens(token);
        return true;
      }
    } catch (error) {
      console.error(error);
      return false;
    }
  }

  setUserGroupPermissionsByGroupName(groupName) {

  }
  // TODO FIX this
  async updateUserPermissions(username, sitewidePermissions) {
    try {
      const data = await this.http.
      post(`/permissions/updateUserSitewidePermissions/${username}`, {sitewidePermissions}, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        return data.body;
      }
    } catch (error) {
      console.error(error);
      return {groupPermissions:[], sitewidePermissions:[]}
    }
  }

  async addNewRoleToGroup(groupId, data) {
    try {
      const result = await this.http.
      post(`/permissions/addRoleToGroup/${groupId}`, {data}, {observe: 'response'}).toPromise();
      if (result.status === 200) {
        return result.body;
      }
    } catch (error) {
      console.error(error);
      if (typeof error.status === 'undefined') {
        this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
      }
      if (error.status === 409) {
        this.errorHandler.handleError(_TRANSLATE(error.error));
      } else if (error.status) {
        this.errorHandler.handleError(_TRANSLATE('Error saving. Please try again.'));
      }
      // Rethrown so the screen stops instead of announcing success over a save that did not land.
      throw error
    }
  }
  async updateRoleInGroup(groupId, role) {
    try {
      const result = await this.http.
      post(`/permissions/updateRoleInGroup/${groupId}`, role, {observe: 'response'}).toPromise();
      if (result.status === 200) {
        return result.body;
      }
    } catch (error) {
      console.error(error);
      if (typeof error.status === 'undefined') {
        this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
      }
      if (error.status === 409) {
        this.errorHandler.handleError(_TRANSLATE(error.error));
      } else if (error.status) {
        this.errorHandler.handleError(_TRANSLATE('Error saving. Please try again.'));
      }
      // Rethrown so the screen stops instead of announcing success over a save that did not land.
      throw error
    }
  }

  async getAllRoles(groupId) {
    try {
      const data = await this.http.get(`/rolesByGroupId/${groupId}/roles`, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        return data.body['data'];
      }
    } catch (error) {
      console.error(error);
      return [];
    }
  }
  async findRoleByName(groupId, roleName) {
    try {
      const data = await this.http.get(`/rolesByGroupId/${groupId}/role/${roleName}`, {observe: 'response'}).toPromise();
      if (data.status === 200) {
        return data.body['data'];
      }
    } catch (error) {
      console.error(error);
      return {};
    }
  }

  getUserGroupPermissions(groupId) {
    const allGroupsPermissions = JSON.parse(localStorage.getItem('permissions'))?.groupPermissions ?? [];
    // Guard the lookup: find() returns undefined when the stored permissions have no
    // entry for this group (e.g. sitewide-only users, or before the group-scoped token
    // has loaded), which would otherwise throw on `.permissions`.
    const groupPermissions = allGroupsPermissions.find(group => group.groupName === groupId)?.permissions ?? [];
    return groupPermissions;
  }
  doesUserHaveAPermission(groupId, permission) {
    const groupPermissions = this.getUserGroupPermissions(groupId);
    return groupPermissions.includes(permission);
  }
  doesUserHaveAllPermissions(groupId, permissions= []) {
    const groupPermissions = this.getUserGroupPermissions(groupId);
    return permissions.every(e => groupPermissions.includes(e));
  }

  doesUserHaveSomePermissions(groupId, permissions) {
    const groupPermissions = this.getUserGroupPermissions(groupId);
    return permissions.some(e => groupPermissions.includes(e));
  }

  async getCustomLoginMarkup() {
    try {
      return <string>await this.http.get('/custom-login-markup', {responseType: 'text'}).toPromise()
    } catch (error) {
      return ''
    }
  }
}
