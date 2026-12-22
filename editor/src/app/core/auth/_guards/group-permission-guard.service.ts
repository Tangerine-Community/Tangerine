import { Injectable } from '@angular/core';
import { ActivatedRouteSnapshot, CanActivate, Router, RouterStateSnapshot } from '@angular/router';
import { AuthenticationService } from '../_services/authentication.service';
import { TangyErrorHandler } from '../../../shared/_services/tangy-error-handler.service';
import { _TRANSLATE } from '../../../shared/_services/translation-marker';

/**
 * Screen gate for a group route: the caller must hold `data.groupPermission` in that group (use with LoginGuard).
 * Not NgxPermissionsGuard, which only knows sitewide permissions. Re-fetches the group token for the URL's
 * group first, since localStorage holds whichever group was entered last; refuses if that fetch fails.
 */
@Injectable()
export class GroupPermissionGuard implements CanActivate {

  constructor(
    private router: Router,
    private authenticationService: AuthenticationService,
    private errorHandler: TangyErrorHandler
  ) { }

  async canActivate(route: ActivatedRouteSnapshot, state: RouterStateSnapshot) {
    const groupId = route.params.groupId || route.params.groupName;
    const permission = route.data && route.data.groupPermission;
    if (!groupId || !permission) {
      return this.deny(groupId);
    }
    const refreshed = await this.authenticationService.getUserGroupPermissionsByGroupName(groupId);
    if (!refreshed) {
      return this.deny(groupId);
    }
    if (this.authenticationService.doesUserHaveAPermission(groupId, permission)) {
      return true;
    }
    return this.deny(groupId);
  }

  private deny(groupId: string) {
    this.errorHandler.handleError(_TRANSLATE('Permission Denied.'));
    this.router.navigate(groupId ? ['groups', groupId] : ['projects']);
    return false;
  }
}
