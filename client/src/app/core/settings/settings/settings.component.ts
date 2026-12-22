import { isArchived } from '../../../shared/_services/is-archived';
import { TangyFormResponseModel } from 'tangy-form/tangy-form-response-model.js';
import { Component, OnInit, ViewChild, ElementRef, AfterContentInit } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { t } from 'tangy-form/util/t.js'
import {VariableService} from "../../../shared/_services/variable.service";
import {LanguagesService} from "../../../shared/_services/languages.service";
import {AppConfigService} from "../../../shared/_services/app-config.service";
import {TeachApiService} from "../../../class/_services/teach-api.service";
import {TangyFormsInfoService} from "../../../tangy-forms/tangy-forms-info-service";
import {_TRANSLATE} from "../../../shared/translation-marker";
import {TangyFormResponse} from "../../../tangy-forms/tangy-form-response.class";
import { AppInfo, DeviceService } from './../../../device/services/device.service';

@Component({
  standalone: false,
  selector: 'app-settings',
  templateUrl: './settings.component.html',
  styleUrls: ['./settings.component.css']
})
export class SettingsComponent implements OnInit, AfterContentInit {
  isArchived = isArchived;

  @ViewChild('container') container: ElementRef;
  translations:any
  window:any
  languageCode = 'en'
  usePouchDbLastSequenceTracking = false
  selected = ''
  classes: any;
  showClassConfig = false;
  info:AppInfo
  ready = false;

  constructor(
    private http: HttpClient,
    private variableService: VariableService,
    private languagesService:LanguagesService,
    private appConfigService:AppConfigService,
    private teach: TeachApiService,
    private tangyFormsInfoService: TangyFormsInfoService,
    private deviceService:DeviceService
  ) { }

  async ngOnInit(): Promise<void> {
    const appConfig = await this.appConfigService.getAppConfig()
    if (appConfig.homeUrl === 'dashboard' || appConfig.homeUrl === 'attendance-dashboard') {
      this.showClassConfig = true;
      await this.teach.initForms();
      this.classes = await this.teach.listAllClasses();
    }
  }

  async ngAfterContentInit() {
    this.languageCode = await this.variableService.get('languageCode')
    this.usePouchDbLastSequenceTracking = await this.variableService.get('usePouchDbLastSequenceTracking')
    this.selected = this.languageCode;
    const translations = <Array<any>>await this.http.get('./assets/translations.json').toPromise();
    const appConfig = await this.appConfigService.getAppConfig()
    let classDashboardOption = ''
    if (appConfig.homeUrl === 'dashboard') {
      // classDashboardOption = `
      // <div class="class-config-content">
      //   <h1>Class Configuration</h1>
      //   <p>Toggle a class 'off' to archive. The toggle will be white when 'off'. Click a class 'on' to enable.  The toggle will be orange when 'on'. </p>
      //   <span *ngFor="let class of classes; let classIndex=index">
      //     <p>
      //       <mat-slide-toggle [checked]="!class.doc.archive"
      //                         (click)="toggleClass(class.id)">Class: ${getClassTitle(class.doc)}</mat-slide-toggle>
      //     </p>
      //   </span>
      // </div>`
    }
    this.container.nativeElement.innerHTML = `
      <tangy-form>
        <tangy-form-item>
          <h1>${t('Settings')}</h1>
          <tangy-select style="height: 130px" label="${t('Please choose your language')}:" name="language" value="${this.languageCode}" required>
            ${translations.map(language => `
              <option value="${language.languageCode}">${t(language.label)}</option>
            `).join('')}
          </tangy-select>
          <tangy-checkbox
            value="${this.usePouchDbLastSequenceTracking ? 'on' : ''}"
            name="usePouchDbLastSequenceTracking"
            label="${t(`Use PouchDB's last sequence tracking when syncing.`)}"
          >
          </tangy-checkbox>

          <p>
            ${t('After submitting updated settings, you will be required to log in again.')}
          </p>
        </tangy-form-item>
      </tangy-form>
        ${classDashboardOption}`
    this.container.nativeElement.querySelector('tangy-form').addEventListener('submit', async (event) => {
      event.preventDefault()
      const response = new TangyFormResponseModel(event.target.response)
      const selectedLanguageCode = response.inputsByName.language.value
      await this.languagesService.setLanguage(selectedLanguageCode, true)
      const usePouchDbLastSequenceTracking = response.inputsByName.usePouchDbLastSequenceTracking.value
        ? true
        : false
      await this.variableService.set('usePouchDbLastSequenceTracking', usePouchDbLastSequenceTracking)
      alert(t('Settings have been updated. You will now be redirected to log in.'))
      window.location.href = window.location.href.replace(window.location.hash, 'index.html')
    })

    const info = this.deviceService.getAppInfo()
    this.info = {
      ...info,
      deviceId: info.deviceId ? info.deviceId : _TRANSLATE('Log in to see Device ID')
    }
    this.ready = true;
  }

  async toggleClass(id) {
    try {
      const doc = await this.teach.getClassResponse(id)
      // Currently archived → enable; currently enabled → archive.
      await this.teach.setClassArchived(id, !isArchived(doc))
    } catch (error) {
      // Not saved: say so, and re-read the list so the switch shows what is stored, not what was tapped.
      console.error('Could not toggle class', error);
      alert(_TRANSLATE('Error saving. Please try again.'));
      this.classes = await this.teach.listAllClasses();
    }
    await this.teach.clearSelection();
  }

  getClassTitle(classResponse:TangyFormResponse) {
    // Show the class NAME (class_name, with fallbacks); the grade field's value can
    // be an object, which rendered as "[object Object]". Fall back to the resolved
    // grade LABEL (a string) so we never print an object.
    return this.teach.getClassLabel(classResponse) || this.teach.getGradeLabel(classResponse) || '';
  }

}
