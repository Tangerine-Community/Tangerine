import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { _TRANSLATE } from '../../shared/_services/translation-marker';
import { TangyErrorHandler } from '../../shared/_services/tangy-error-handler.service';
import { id as generate } from 'rangen';
import { WindowRef } from '../../core/window-ref.service';
import { Loc } from 'tangy-form/util/loc.js';
import {v4 as uuidv4} from 'uuid';
import { getTabId } from '../../shared/_services/editor-presence.service';

@Injectable()
export class FilesService {

  constructor(
    private windowRef: WindowRef,
    private httpClient: HttpClient,
    private errorHandler: TangyErrorHandler
  ) { }

  async get(groupId: string, filePath:string) {
    return await this.httpClient.get(`/app/${groupId}/assets/${filePath}`).toPromise()
  }

  // `formsListMutation` marks a STRUCTURAL forms.json change (add / archive / delete) so the
  // server applies the group lock. Leave false for a form editor's title-only forms.json write.
  async save(groupId: string, filePath, fileContents, formsListMutation = false) {
    try {
      const file = {
        groupId,
        filePath,
        // Per-tab id so the server's forms.json group-lock can tell this author's tab apart.
        tabId: getTabId(),
        formsListMutation,
        fileContents: typeof fileContents === 'object' ? JSON.stringify(fileContents, null, 2) : fileContents
      };
      await this.httpClient.post('/editor/file/save', file).toPromise();
    } catch (error) {
      // Every failure reaches the caller (a 409 lock included) so the screen never reports a write
      // that did not land as saved.
      if (typeof error.status === 'undefined') {
        this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
      }
      throw error;
    }
  }
  async delete(groupId: string, filePath: string) {
    try {
      const params = {
        groupId,
        filePath
      };
      await this.httpClient.delete('/editor/file/save', { params }).toPromise();
    } catch (error) {
      if (typeof error.status === 'undefined') {
        this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'));
      }
      throw error;
    }
  }

}
