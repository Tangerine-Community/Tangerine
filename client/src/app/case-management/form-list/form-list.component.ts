import { TangyFormsInfoService } from 'src/app/tangy-forms/tangy-forms-info-service';
import { isStartableForm, unlistedFormIds } from 'src/app/tangy-forms/form-listing';


import { Component, OnInit } from '@angular/core';

import { UserService } from '../../shared/_services/user.service';

@Component({
  standalone: false,
  selector: 'app-form-list',
  templateUrl: './form-list.component.html',
  styleUrls: ['./form-list.component.css']
})
export class FormListComponent implements OnInit {
  formList;
  unlisted = new Set<string>();
  drafts: any[] = [];
  completed: any[] = [];
  activeTab: 'forms' | 'visits' = 'forms';
  skeletons = [0, 1, 2, 3];
  constructor(
    private tangyFormsInfoService: TangyFormsInfoService,
    private userService: UserService
  ) {
  }
  async ngOnInit() {
    await this.getFormList();
    this.getDrafts();
    this.getCompleted();
  }
  async getFormList() {
    try {
      const forms = await this.tangyFormsInfoService.getFormsInfo();
      this.unlisted = unlistedFormIds(forms);
      this.formList = forms.filter(isStartableForm);
    } catch (error) {
      console.error(error);
      this.formList = [];
    }
  }
  async getDrafts() {
    try {
      const userDb = await this.userService.getUserDatabase();
      const result = await userDb.query('tangy-form/responsesUnLockedAndNotUploaded', { include_docs: true });
      const titleById = {};
      (this.formList || []).forEach(form => titleById[form.id] = form.title);
      this.drafts = result.rows
        .map(row => row.doc)
        .filter(doc => doc && doc.complete === false && doc.form && doc.form.id !== 'user-profile' && !this.unlisted.has(doc.form.id))
        .map(doc => ({
          _id: doc._id,
          title: titleById[doc.form.id] || (doc.form && doc.form.title) || doc.form.id,
          lastSaved: doc.tangerineModifiedOn || doc.lastModified || doc.startUnixtime || null,
          progress: this.computeProgress(doc)
        }))
        .sort((a, b) => (b.lastSaved || 0) - (a.lastSaved || 0));
    } catch (error) {
      console.error(error);
      this.drafts = [];
    }
  }
  async getCompleted() {
    try {
      const userDb = await this.userService.getUserDatabase();
      const result = await userDb.query('tangy-form/responsesCompleted', { include_docs: true });
      const titleById = {};
      (this.formList || []).forEach(form => titleById[form.id] = form.title);
      this.completed = result.rows
        .map(row => row.doc)
        .filter(doc => doc && doc.complete === true && doc.form && doc.form.id !== 'user-profile' && !this.unlisted.has(doc.form.id))
        .map(doc => {
          // A response is "synced" once it has been uploaded and has not been
          // modified since (matches the sync view's uploadDatetime > tangerineModifiedOn rule).
          const modifiedOn = doc.tangerineModifiedOn || doc.lastModified || 0;
          const synced = !!doc.uploadDatetime && doc.uploadDatetime > modifiedOn;
          return {
            _id: doc._id,
            title: titleById[doc.form.id] || (doc.form && doc.form.title) || doc.form.id,
            completedOn: modifiedOn || doc.uploadDatetime || null,
            synced,
            syncedOn: synced ? doc.uploadDatetime : null
          };
        })
        .sort((a, b) => (b.completedOn || 0) - (a.completedOn || 0));
    } catch (error) {
      console.error(error);
      this.completed = [];
    }
  }
  // Approximate completion: share of visible inputs that have a value. Good enough
  // for a progress bar without depending on tangy-form's internal item status.
  computeProgress(doc): number {
    let total = 0;
    let filled = 0;
    (doc.items || []).forEach(item => {
      (item.inputs || []).forEach(input => {
        if (!input || input.hidden) {
          return;
        }
        total++;
        const value = input.value;
        const hasValue = Array.isArray(value)
          ? value.length > 0
          : (value !== undefined && value !== null && value !== '');
        if (hasValue) {
          filled++;
        }
      });
    });
    return total > 0 ? Math.round((filled / total) * 100) : 0;
  }
}
