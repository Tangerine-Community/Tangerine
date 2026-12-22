import { UserAccount } from './../shared/_classes/user-account.class';
import { AfterContentInit, ElementRef, Component, ViewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';

import { UserService } from '../shared/_services/user.service';
import {AppConfigService} from "../shared/_services/app-config.service";
import { _TRANSLATE } from '../shared/translation-marker';

@Component({
  standalone: false,
  selector: 'app-user-profile',
  templateUrl: './user-profile.component.html',
  styleUrls: ['./user-profile.component.css']
})
export class UserProfileComponent implements AfterContentInit {

  tangyFormSrc: any;
  tangyFormResponse: {};
  returnUrl: string; // stores the value of the url to redirect to after login
  @ViewChild('container', {static: true}) container: ElementRef;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private http: HttpClient,
    private userService: UserService,
    private appConfigService: AppConfigService
  ) { }

  async ngAfterContentInit() {
    const appConfig = await this.appConfigService.getAppConfig();
    const userAccount = await this.userService.getUserAccount(this.userService.getCurrentUser())
    const homeUrl = appConfig.homeUrl;
    this.returnUrl = this.route.snapshot.queryParams['returnUrl'] || homeUrl;
    const userDb = await this.userService.getUserDatabase();
    const container = this.container.nativeElement
    let formHtml =  await this.http.get('./assets/user-profile/form.html', {responseType: 'text'}).toPromise();
    container.innerHTML = formHtml
    let formEl = container.querySelector('tangy-form')
    // Improved SP1 (S3c.5): the improved-mode profile keeps the registration-time doc around so
    // the sync scope and the anchor survive a designed-form save, and
    // so the form's location input can be prefilled + constrained to the registered scope.
    const improvedMode = appConfig.syncCompatibilityMode === 'improved'
    let priorProfileDoc: any = null
    formEl.addEventListener('submit', async (event) => {
      event.preventDefault()
      const profileDoc = formEl.store.getState()
      if (improvedMode && !this.improvedProfileGuard(profileDoc, priorProfileDoc, formEl)) {
        return
      }
      await this.saveProfile(userDb, profileDoc, userAccount)
    })
    try {
      priorProfileDoc = await userDb.get(userAccount.userUUID)
      formEl.response = priorProfileDoc
    } catch(e) {
      formEl.newResponse()
    }
    if (improvedMode && priorProfileDoc) {
      // Let the form render, then prefill the designed form's location input from the anchor the
      // registration wizard captured (only when the input is still empty).
      setTimeout(() => this.prefillImprovedLocation(container, priorProfileDoc), 0)
    }
  }

  // Save the profile, then leave. A save that does not land keeps the user on the form with an error.
  async saveProfile(userDb, profileDoc, userAccount) {
    // Refresh _rev first: a sync stamping the profile doc while the form is open would cause an unrecoverable 409.
    try {
      const current = await userDb.get(profileDoc._id)
      profileDoc._rev = current._rev
    } catch (e) {
      // No such doc yet: fall through and let the put create it.
    }
    try {
      await userDb.put(profileDoc)
      if (!userAccount.initialProfileComplete) {
        await this.userService.saveUserAccount(<UserAccount>{ ...userAccount, initialProfileComplete:true })
      }
      await this.userService.setCurrentUser(this.userService.getCurrentUser())
    } catch (e) {
      console.error('Saving the user profile failed', e)
      alert(_TRANSLATE('Error saving. Please try again.'))
      return false
    }
    this.router.navigate([this.returnUrl]);
    return true
  }

  /**
   * Constrain the profile `location` picker to the registered sync scope (filter-by) and prefill it
   * from the registration anchor; `improvedProfileGuard` stays the authoritative backstop.
   */
  prefillImprovedLocation(container: any, priorProfileDoc: any) {
    try {
      const locEl: any = container.querySelector('tangy-location[name="location"]')
      if (!locEl) { return }
      const scope = Array.isArray(priorProfileDoc.syncScope) ? priorProfileDoc.syncScope : []
      const filterIds = scope
        .map(entry => Array.isArray(entry.path) && entry.path.length > 0 ? entry.path[entry.path.length - 1].value : null)
        .filter(v => !!v)
      if (filterIds.length > 0) { locEl.setAttribute('filter-by', filterIds.join(',')) }
      const anchor = this.findLocationValue(priorProfileDoc)
      if (anchor && anchor.length > 0 && (!Array.isArray(locEl.value) || locEl.value.length === 0)) {
        locEl.value = JSON.parse(JSON.stringify(anchor))
      }
    } catch (e) {
      console.log('Improved profile location prefill skipped: ' + e)
    }
  }

  /**
   * Before saving an improved-mode profile: carry sync fields forward, keep `location` inside the registered scope.
   * @returns false (and alerts) when the save must be blocked.
   */
  improvedProfileGuard(profileDoc: any, priorProfileDoc: any, formEl: any): boolean {
    if (!priorProfileDoc) { return true }
    if (priorProfileDoc.syncScope && !profileDoc.syncScope) {
      profileDoc.syncScope = priorProfileDoc.syncScope
    }
    const scope = Array.isArray(profileDoc.syncScope) ? profileDoc.syncScope : []
    const location = this.findLocationValue(profileDoc)
    if (scope.length > 0 && location && location.length > 0) {
      const insideScope = scope.some(entry =>
        Array.isArray(entry.path) && entry.path.length > 0 && entry.path.length <= location.length &&
        entry.path.every((node, i) => location[i] && location[i].value === node.value)
      )
      if (!insideScope) {
        const locEl: any = formEl.querySelector('tangy-location[name="location"]')
        if (locEl) { locEl.invalid = true }
        alert('Your location must be inside the areas assigned to you. Ask an administrator to change your sync areas.')
        return false
      }
    }
    if (!location || location.length === 0) {
      const priorAnchor = this.findLocationValue(priorProfileDoc)
      if (priorAnchor && priorAnchor.length > 0 && profileDoc.items && profileDoc.items[0]) {
        profileDoc.items[0].inputs = [
          ...(profileDoc.items[0].inputs || []),
          { name: 'location', tagName: 'TANGY-LOCATION', value: JSON.parse(JSON.stringify(priorAnchor)) }
        ]
      }
    }
    return true
  }

  /** First non-empty `location` input value on a profile doc ([{level,value,label}, …]). */
  private findLocationValue(doc: any): Array<any> | null {
    if (!doc || !Array.isArray(doc.items)) { return null }
    for (const item of doc.items) {
      const input = (item.inputs || []).find(i => i && i.name === 'location' && Array.isArray(i.value) && i.value.length > 0)
      if (input) { return input.value }
    }
    return null
  }

}
