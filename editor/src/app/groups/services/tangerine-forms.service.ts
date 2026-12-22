import { ServerConfigService } from './../../shared/_services/server-config.service';
import { FormSearchSettings, CustomSyncSettings, CouchdbSyncSettings } from './../../shared/_classes/tangerine-form.class';
import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { _TRANSLATE } from '../../shared/_services/translation-marker';
import { TangyErrorHandler } from '../../shared/_services/tangy-error-handler.service';
import { id as generate } from 'rangen';
import { WindowRef } from '../../core/window-ref.service';
import { Loc } from 'tangy-form/util/loc.js';
import {v4 as uuidv4} from 'uuid';
import { TangerineFormInfo, TangerineForm } from '../../../../src/app/shared/_classes/tangerine-form.class';
import { FilesService } from './files.service';

export interface HeaderInfo {
  key:string
  header:string
}

export interface CsvTemplate {
  _id:string
  title:string
  formId:string
  headers: Array<string>
}

/** Platform forms every group needs; they can be edited but not deleted. */
export const UNDELETABLE_FORM_IDS = ['user-profile', 'reports', 'about'];

@Injectable()
export class TangerineFormsService {
  constructor(
    private windowRef: WindowRef,
    private httpClient: HttpClient,
    private errorHandler: TangyErrorHandler,
    private serverConfig: ServerConfigService,
    private filesService: FilesService
  ) { }

  async getFormsInfo(groupId: string) {
    try {
      return <Array<TangerineFormInfo>>await this.filesService.get(groupId, './forms.json')
    } catch (error) {
      console.error(error);
      if (typeof error.status === 'undefined') {
        this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
      }
    }
  }
  
  async saveFormsInfo(groupId: string, formsInfo:Array<TangerineFormInfo>) {
    await this.filesService.save(groupId, `./forms.json`, formsInfo)
  }

  async listCsvTemplates(groupId) {
   return <Array<CsvTemplate>>await this.httpClient.get(`/app/${groupId}/csv-templates/list`).toPromise()
  }

  async createCsvTemplate(groupId) {
    return <CsvTemplate>await this.httpClient.post(`/app/${groupId}/csv-templates/create`, {}).toPromise()
  }

  async readCsvTemplate(groupId, templateId) {
    return <CsvTemplate>await this.httpClient.get(`/app/${groupId}/csv-templates/read/${templateId}`).toPromise()
  }

  async updateCsvTemplate(groupId, csvTemplate:CsvTemplate) {
    return <CsvTemplate>await this.httpClient.post(`/app/${groupId}/csv-templates/update`,  csvTemplate).toPromise()
  }

  async deleteCsvTemplate(groupId, templateId) {
    return <CsvTemplate>await this.httpClient.delete(`/app/${groupId}/csv-templates/delete/${templateId}`).toPromise()
  }

  async getCsvHeaders(groupId, formId) {
   return <Array<HeaderInfo>>await this.httpClient.get(`/app/${groupId}/csv-headers/${formId}`).toPromise()
  }

  async createForm(groupId, formTitle = 'New Form', formContents = '') {
    const config = await this.serverConfig.getServerConfig()
    const formId = `form-${uuidv4()}`
    const formInfo = <TangerineFormInfo>{
      id: formId,
      type: 'form',
      title: formTitle,
      src: `./assets/${formId}/form.html`,
      searchSettings:  <FormSearchSettings>{
        shouldIndex: false,
        variablesToIndex: [],
        primaryTemplate: '',
        secondaryTemplate: ''
      },
      customSyncSettings: <CustomSyncSettings>{
        enabled: false,
        push: false,
        pull: false,
        excludeIncomplete:false
      },
      couchdbSyncSettings: <CouchdbSyncSettings>{
        enabled: config.enabledModules.includes('sync-protocol-2') ? true : false,
        push: true,
        pull: false,
        filterByLocation: false
      }
    }
    let safeFormContents = ''
    if (formContents === '') {
      safeFormContents = `
        <tangy-form id="${formInfo.id}" title="${formTitle}">
          <tangy-form-item id="item_${uuidv4()}" title="Item 1">
            <template>
              <tangy-input name="input1" label="First question..."></tangy-input>
            </template>
          </tangy-form-item>
        </tangy-form>
      `
    } else {
      const templateEl = document.createElement('template')
      templateEl.innerHTML = formContents
      templateEl.content.querySelector('tangy-form').setAttribute('id', formId)
      safeFormContents = templateEl.innerHTML
    }
          
    const formsInfo = await this.getFormsInfo(groupId)
    const updatedFormsInfo = [...formsInfo, formInfo]
    // Structural change to the shared list — flag it so the server's group lock applies.
    await this.filesService.save(groupId, `./forms.json`, updatedFormsInfo, true)
    try {
      await this.filesService.save(groupId, `./${formId}/form.html`, safeFormContents)
    } catch (error) {
      // forms.json already lists the form, so say so rather than a plain "could not create".
      throw Object.assign(new Error(_TRANSLATE('The form was added to the forms list, but its contents were not saved. Delete it and try again.')), { partial: true, cause: error })
    }
    return formId
  }

  async getForm(groupId, formId): Promise<TangerineForm> {
    const formInfo = (await this.getFormsInfo(groupId)).find(formInfo => formInfo.id === formId)
    return <TangerineForm>{
      ...formInfo,
      contents: await this.httpClient.get(`/app/${groupId}/${formInfo.src}`, { responseType: 'text' }).toPromise()
    }
  }

  async deleteForm(groupId, formId) {
    try {
      if (UNDELETABLE_FORM_IDS.includes(formId)) { throw new Error(`${formId} cannot be deleted`); }
      const formsInfo = await this.getFormsInfo(groupId);
      await this.filesService.save(groupId, './forms.json', formsInfo.filter(formInfo => formInfo.id !== formId), true);
      try {
        await this.filesService.delete(groupId, `./${formId}/form.html`);
      } catch (error) {
        throw Object.assign(new Error(_TRANSLATE('The form was removed from the forms list, but its file could not be deleted.')), { partial: true, cause: error });
      }
    } catch (error) {
      // A group-lock 409 or a half-done delete goes to the caller untouched; anything else is
      // toasted here AND rethrown, so no caller treats it as done.
      if (error && (error.status === 409 || error.partial)) { throw error; }
      this.errorHandler.handleError(_TRANSLATE('Could not Delete Form.'));
      throw error;
    }
  }
  async archiveForm(groupId: string, formId: string) {
    try {
      const formsInfo = await this.getFormsInfo(groupId);
      const formsJSON = formsInfo.map(form => {
        if (form.id === formId) {
          return { ...form, archived: true };
        } else { return form; }
      });
      await this.filesService.save(groupId, './forms.json', formsJSON, true);
    } catch (error) {
      if (error && error.status === 409) { throw error; }
      this.errorHandler.handleError(_TRANSLATE('Could not Archive Form.'));
      throw error;
    }

  }
  async unArchiveForm(groupId: string, formId: string) {
    try {
      const formsInfo = await this.getFormsInfo(groupId);
      const formsJSON = formsInfo.map(form => {
        if (form.id === formId) {
          return { ...form, archived: false };
        } else { return form; }
      });
      await this.filesService.save(groupId, './forms.json', formsJSON, true);
    } catch (error) {
      if (error && error.status === 409) { throw error; }
      this.errorHandler.handleError(_TRANSLATE('Could not Unarchive Form.'));
      throw error;
    }

  }
  /**
   * Show or hide a form in the tablet's form listing. Always writes an explicit boolean: readers
   * disagree on what an undefined `listed` means.
   */
  async setFormListed(groupId: string, formId: string, listed: boolean) {
    try {
      const formsInfo = await this.getFormsInfo(groupId);
      const formsJSON = formsInfo.map(form => form.id === formId ? { ...form, listed } : form);
      await this.filesService.save(groupId, './forms.json', formsJSON, true);
    } catch (error) {
      if (error && error.status === 409) { throw error; }
      this.errorHandler.handleError(_TRANSLATE('Could not change whether this form is listed.'));
      throw error;
    }
  }
  async copyForm(formId, sourceGroupId, targetGroupId) {
    console.log(`Copy form ${formId} from ${sourceGroupId} to ${targetGroupId}`)
    // Get form title and contents.
    const form = await this.getForm(sourceGroupId, formId)
    // Create it...
    await this.createForm(targetGroupId, form.title, form.contents)
  }

}
