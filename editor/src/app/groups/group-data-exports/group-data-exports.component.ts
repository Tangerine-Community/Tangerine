import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { Component, OnInit } from '@angular/core';
import { Breadcrumb } from 'src/app/shared/_components/breadcrumb/breadcrumb.component';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';

const FIELD_NAME = /^[A-Za-z_][\w.-]{0,63}$/;

/**
 * Edits the `pii` list of the group's reporting-config.json: input names removed from
 * the sanitized CSV and from every MySQL export.
 */
@Component({
  standalone: false,
  selector: 'app-group-data-exports',
  templateUrl: './group-data-exports.component.html',
  styleUrls: ['./group-data-exports.component.css']
})
export class GroupDataExportsComponent implements OnInit {

  title = _TRANSLATE('Data exports');
  breadcrumbs: Array<Breadcrumb> = [<Breadcrumb>{ label: _TRANSLATE('Data exports'), url: 'data-exports' }];
  ready = false;
  pii: string[] = [];
  formIdentifiers: string[] = [];
  suggested = false;
  newField = '';
  validationError = '';
  statusMessage = '';

  constructor(private http: HttpClient, private route: ActivatedRoute) { }

  private get url() {
    return `/app/${this.route.snapshot.paramMap.get('groupId')}/settings/data-exports`;
  }

  async ngOnInit() {
    const data: any = await this.http.get(this.url).toPromise();
    this.pii = data.pii || [];
    this.formIdentifiers = data.formIdentifiers || [];
    this.suggested = data.suggested === true;
    this.ready = true;
  }

  /** Adds `newField` to the list once, when it is a valid input name. */
  addField() {
    const name = (this.newField || '').trim();
    this.statusMessage = '';
    if (!FIELD_NAME.test(name)) {
      this.validationError = _TRANSLATE('Use the input name exactly: letters, numbers and _ only, no spaces.');
      return;
    }
    this.validationError = '';
    if (!this.pii.includes(name)) { this.pii = [...this.pii, name]; }
    this.newField = '';
  }

  /** @param name the input name to take off the list */
  removeField(name: string) {
    this.pii = this.pii.filter(n => n !== name);
    this.statusMessage = '';
  }

  async save() {
    this.validationError = '';
    this.statusMessage = '';
    try {
      const data: any = await this.http.put(this.url, { pii: this.pii }).toPromise();
      this.pii = data.pii;
      this.suggested = false;
      this.statusMessage = _TRANSLATE('Saved.');
    } catch (error) {
      this.validationError = _TRANSLATE('Could not save the list.');
    }
  }
}
