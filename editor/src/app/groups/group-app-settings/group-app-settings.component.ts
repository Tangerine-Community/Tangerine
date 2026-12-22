import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { Component, OnInit } from '@angular/core';
import { Breadcrumb } from 'src/app/shared/_components/breadcrumb/breadcrumb.component';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';

/**
 * Edits the app-config.json settings the server allows: language, sync of unsubmitted records,
 * after-submit, kiosk mode, profile editing, login text and, with the class module, Teach settings.
 */
@Component({
  standalone: false,
  selector: 'app-group-app-settings',
  templateUrl: './group-app-settings.component.html',
  styleUrls: ['../group-data-exports/group-data-exports.component.css', './group-app-settings.component.css']
})
export class GroupAppSettingsComponent implements OnInit {

  title = _TRANSLATE('App settings');
  breadcrumbs: Array<Breadcrumb> = [<Breadcrumb>{ label: _TRANSLATE('App settings'), url: 'app-settings' }];
  ready = false;
  settings: any;
  languages: Array<{ label: string, languageCode: string }> = [];
  classEnabled = false;
  exitClicksMin = 5;
  exitClicksMax = 15;
  percentOptions = Array.from({ length: 21 }, (_, i) => i * 5);
  thresholds = [
    { label: _TRANSLATE('Attendance'), primary: 'attendancePrimaryThreshold', secondary: 'attendanceSecondaryThreshold' },
    { label: _TRANSLATE('Scoring'), primary: 'scoringPrimaryThreshold', secondary: 'scoringSecondaryThreshold' },
    { label: _TRANSLATE('Behaviour'), primary: 'behaviorPrimaryThreshold', secondary: 'behaviorSecondaryThreshold' }
  ];
  validationError = '';
  statusMessage = '';

  constructor(private http: HttpClient, private route: ActivatedRoute) { }

  private get url() {
    return `/app/${this.route.snapshot.paramMap.get('groupId')}/settings/app`;
  }

  async ngOnInit() {
    const data: any = await this.http.get(this.url).toPromise();
    this.settings = data.settings;
    this.languages = data.languages || [];
    this.classEnabled = data.classEnabled === true;
    this.ready = true;
  }

  addTerm() {
    this.settings.teachProperties.unitDates.push({ name: '', start: '', end: '' });
  }

  /** @param i index of the term to remove */
  removeTerm(i: number) {
    this.settings.teachProperties.unitDates.splice(i, 1);
  }

  addReason() {
    this.settings.teachProperties.studentLeaveReasons.push({ label: '' });
  }

  /** @param i index of the reason to remove */
  removeReason(i: number) {
    this.settings.teachProperties.studentLeaveReasons.splice(i, 1);
  }

  /** The PUT body: every setting, and Teach settings only when the class module is on. */
  private body() {
    const { teachProperties, ...rest } = this.settings;
    return this.classEnabled ? { ...rest, teachProperties } : rest;
  }

  async save() {
    this.validationError = '';
    this.statusMessage = '';
    try {
      const data: any = await this.http.put(this.url, this.body()).toPromise();
      this.settings = data.settings;
      this.statusMessage = _TRANSLATE('Saved. Release the app to send the change to tablets.');
    } catch (error) {
      const e = (error && error.error) || {};
      this.validationError = `${_TRANSLATE('This value is not allowed:')} ${e.field || ''}`;
    }
  }
}
