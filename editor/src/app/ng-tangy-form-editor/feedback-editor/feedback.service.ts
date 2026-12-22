import { Injectable } from '@angular/core';
import {Feedback} from "./feedback";
import {ActivatedRoute} from "@angular/router";
import {HttpClient} from "@angular/common/http";
import {FormMetadata} from "./form-metadata";
import { catchError, map, tap } from 'rxjs/operators';
import {Observable, of} from "rxjs";
import { fitSummarySlots } from './summary-slots';


// @Injectable({
//   providedIn: 'root'
// })
@Injectable()
export class FeedbackService {

  result: string;
  form:FormMetadata;

  constructor(
    private route: ActivatedRoute,
    private http: HttpClient,
  ) { }

  getFeedback():any {
    let feedback:Feedback = new Feedback()
    return feedback
  }

  /** Where a form's feedback lives. Flat rather than in a `feedback/` directory because the
   *  service worker precaches only top-level group files, so a nested file would be missing
   *  offline — which is the one thing feedback content cannot be. */
  private fileName(formId:string) {
    return `feedback-${formId}.json`
  }

  /**
   * Every feedback item for a form: the per-form file, falling back to `feedbackItems` in forms.json for unmigrated groups.
   */
  async getItems(groupName:string, formId:string):Promise<Array<Feedback>> {
    return (await this.getFile(groupName, formId)).items
  }

  /**
   * The whole file: items plus form-level `rules` (history overrides past the quotas) and `limits` (caps on end-of-visit discussion).
   * Teach writes neither, so both come back empty for existing files.
   */
  async getFile(groupName:string, formId:string):Promise<{items:Array<Feedback>, rules:any, limits:any, rest:any}> {
    try {
      const file = <any>await this.http.get(`/editor/${groupName}/content/${this.fileName(formId)}`).toPromise()
      // The oldest files are a bare array of items, with nowhere to put settings.
      const items = Array.isArray(file) ? file : (file && file.items) || []
      const rules = (!Array.isArray(file) && file && file.rules) || {}
      const limits = (!Array.isArray(file) && file && file.limits) || {}
      // Keys no editor screen writes -- a coach file's numbered `topics`, its `trendWindow` -- go
      // back out untouched on every save, or editing one message deletes them.
      const rest = Array.isArray(file) || !file ? {} : Object.assign({}, file)
      delete rest.formId; delete rest.items; delete rest.rules; delete rest.limits
      return {items: <Array<Feedback>>items, rules, limits, rest}
    } catch (e) {
      const form = await this.getForm(groupName, formId)
      return {items: <Array<Feedback>>((form && form.feedbackItems) || []), rules: {}, limits: {}, rest: {}}
    }
  }

  /** Replace the form-level settings, leaving every item untouched. */
  async saveSettings(groupName:string, formId:string, rules:any, limits:any) {
    const file = await this.getFile(groupName, formId)
    return await this.saveItems(groupName, formId, file.items, rules, limits, file.rest)
  }

  /**
   * Make the form hold one message box per message in `total`. True when the form was rewritten.
   *
   * Goes through `/editor/file/save` like the Text Editor tab, so the server's form lock applies and the Form Editor rebuilds from disk.
   */
  async fitSummarySlots(groupName:string, formId:string, total:number):Promise<boolean> {
    const formHtml = await this.http.get(`/editor/${groupName}/content/${formId}/form.html`, {responseType: 'text'}).toPromise()
    const fitted = fitSummarySlots(formHtml, total)
    if (fitted === formHtml) { return false }
    await this.http.post('/editor/file/save', {
      groupId: groupName,
      filePath: `./${formId}/form.html`,
      fileContents: fitted
    }).toPromise()
    return true
  }

  /** Ids only have to be unique within one form's file. */
  private newId(formId:string) {
    return 'fb-' + formId.replace(/^form-/, '').substring(0, 8) + '-' + Date.now().toString(36)
  }

  /**
   * Write the whole set for one form, and make sure forms.json is not still carrying a copy.
   *
   * Clears the forms.json copy too, so unmigrated groups do not keep a stale second source.
   */
  private async saveItems(groupName:string, formId:string, items:Array<Feedback>, rules?:any, limits?:any, rest?:any) {
    // Only write rules/limits when non-empty; callers re-read the file so an item edit never drops them.
    const body:any = Object.assign({formId, items}, rest || {})
    if (rules && Object.keys(rules).length) { body.rules = rules }
    if (limits && Object.keys(limits).length) { body.limits = limits }
    await this.http.post('/editor/file/save', {
      groupId: groupName,
      filePath: `./${this.fileName(formId)}`,
      fileContents: JSON.stringify(body)
    }).toPromise()

    const formsJson = await this.http.get<Array<FormMetadata>>(`/editor/${groupName}/content/forms.json`).toPromise()
    const stale = formsJson.find(formInfo => formInfo.id === formId && formInfo['feedbackItems'])
    if (stale) {
      const updated = formsJson.map(formInfo => {
        const copy = Object.assign({}, formInfo)
        if (copy.id === formId) { delete copy['feedbackItems'] }
        return copy
      })
      await this.http.post('/editor/file/save', {
        groupId: groupName,
        filePath: `./forms.json`,
        fileContents: JSON.stringify(updated)
      }).toPromise()
    }
    return items
  }

  /**
   * Add or replace one item.
   *
   * Keyed by `id` (not subtask and band), so one subtask can carry several tagged items for a band.
   */
  async update(groupName:string, formId:string, feedback: Feedback) {
    const file = await this.getFile(groupName, formId)
    if (!feedback.id) { feedback.id = this.newId(formId) }
    const kept = file.items.filter(item => item.id !== feedback.id)
    kept.push(feedback)
    return await this.saveItems(groupName, formId, kept, file.rules, file.limits, file.rest)
  }

  async delete(groupName:string, formId:string, id:string) {
    const file = await this.getFile(groupName, formId)
    return await this.saveItems(groupName, formId, file.items.filter(item => item.id !== id), file.rules, file.limits, file.rest)
  }

  async edit(groupName:string, formId:string, id:string) {
    const items = await this.getItems(groupName, formId)
    return items.find(item => item.id === id)
  }

  public async getForm(groupName: string, formId: string) {
    let formsJson = await this.http.get<Array<FormMetadata>>(`/editor/${groupName}/content/forms.json`).toPromise()
    let formMetadata:FormMetadata = formsJson.find(form => form.id === formId)
    return formMetadata;
  }

  /**
   * Handle Http operation that failed.
   * Let the app continue.
   * @param operation - name of the operation that failed
   * @param result - optional value to return as the observable result
   */
  private handleError<T> (operation = 'operation', result?: T) {
    return (error: any): Observable<T> => {

      // TODO: send the error to remote logging infrastructure
      console.error("Error: " + error); // log to console instead

      // TODO: better job of transforming error for user consumption
      // this.log(`${operation} failed: ${error.message}`);

      // Let the app keep running by returning an empty result.
      return of(result as T);
    };
  }

  /**
   * Creates an array of tangy-form-items; each item has an array of children elements populated with the item's children with a name attribute
   * @param formHtml
   * @returns {Promise<*[]>}
   */
  async createFormItemsList(formHtml) {

    let templateEl = document.createElement("template")
    templateEl.innerHTML = formHtml
    let items = Array.from(templateEl.content.querySelectorAll('tangy-form-item'));
    let curriculumForms = items.map(itemEl => {
      // @ts-ignore
      let obj = itemEl.getProps()
      // @ts-ignore
      let children = items.map(child =>  child.getProps())
      obj['children'] = children
      return obj
    })
    return curriculumForms
  }
}
