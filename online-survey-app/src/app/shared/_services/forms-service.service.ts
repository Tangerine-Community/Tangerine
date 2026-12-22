import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Form } from '../classes/form';
import { AppConfigService } from './app-config.service';
import { SurveyMediaItem, SendResult } from '../../tangy-forms/survey-media';

@Injectable({
  providedIn: 'root'
})
export class FormsService {

  constructor(
    private httpClient: HttpClient, 
    private appConfigService: AppConfigService
  ) { }

  async getForms(): Promise<Form[]> {
    try {
      return await this.httpClient.get('./assets/forms.json').toPromise() as Form[];
    } catch (error) {
      console.error(error);
    }
  }

  async getFormById(formId: string): Promise<Form> {
    try {
      return (await this.getForms()).find(e => e.id === formId);
    } catch (error) {
      console.error(error);
    }
  }

  async getFormMarkUpById(formId): Promise<string> {
    try {
      const formSrc = (await (this.getFormById(formId))).src;
      return await this.httpClient.get(formSrc, { responseType: 'text' }).toPromise();
    } catch (error) {
      console.error(error);
    }
  }

  async uploadFormResponse(formResponse): Promise<boolean>{
    try {
      const config = await this.appConfigService.getAppConfig();

      // Set the groupId or it will be missing from the form
      // TODO: Move this logic to tangy-form so it happens for all responses
      formResponse.groupId = config.groupId

      // HttpHeaders is immutable: set() returns a new instance, so chain the calls.
      // Send the login JWT so the server can attribute the response to the user-profile.
      const headers = new HttpHeaders()
        .set('formUploadToken', config.uploadKey)
        .set('authorization', sessionStorage.getItem('token') || '');
      const data = await this.httpClient.post(config.formUploadURL, formResponse, {headers, observe: 'response'}).toPromise();
      return data.status === 200;
    } catch (error) {
      console.error(error);
      return false;
    }
  }

  // One photo, video or audio file of a response, sent before the response itself. The server names
  // and stages it, and keeps it once the response is saved. 409 = already accepted (a retry);
  // 413/415 = this file can never be accepted, so it is dropped and the response still goes.
  async uploadMedia(responseId: string, item: SurveyMediaItem): Promise<SendResult> {
    try {
      const config = await this.appConfigService.getAppConfig();
      const url = `${config.formUploadURL.replace('/saveResponse/', '/media/')}/${encodeURIComponent(responseId)}/${encodeURIComponent(item.inputName)}/${item.part}`;
      const body = new FormData();
      body.append('file', item.blob, item.inputName);
      const headers = new HttpHeaders()
        .set('formUploadToken', config.uploadKey)
        .set('authorization', sessionStorage.getItem('token') || '');
      await this.httpClient.post(url, body, {headers, observe: 'response'}).toPromise();
      return 'ok';
    } catch (error) {
      if (error && error.status === 409) return 'ok';
      if (error && (error.status === 413 || error.status === 415)) return 'dropped';
      console.error(error);
      return 'fail';
    }
  }
}
