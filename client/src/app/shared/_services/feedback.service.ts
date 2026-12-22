import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Feedback, FEEDBACK_ALL_PERCENTILES, FEEDBACK_ALL_FORM_ITEMS } from '../../class/feedback';
import { FormMetadata } from '../../class/form-metadata';

/**
 * Reading authored feedback for a form; knows nothing about students, classes or PouchDB.
 * Load-bearing (pinned by feedback.service.spec.ts): the `String()` comparison on `percentile`,
 * the four ranked scopes, and the message being eval'd against this file's local scope.
 */
@Injectable({ providedIn: 'root' })
export class FeedbackService {

  constructor(private http: HttpClient) {}

  /** forms.json. Public because the coach facade needs to know which forms carry feedback. */
  public async getFormList(): Promise<Array<FormMetadata>> {
    return await this.http.get<Array<FormMetadata>>('./assets/forms.json').toPromise();
  }

  public calculatePercentile(score) {
    let percentile;
    if (score >= 80) {
      percentile = 4;
    } else if (score >= 60 && score <= 79) {
      percentile = 3;
         } else if (score >= 40 && score <= 59) {
      percentile = 2;
         } else if (score >= 20 && score <= 39) {
      percentile = 1;
         } else {
      percentile = 0;
         }
    return percentile;
  }

  public calculatePercentileRange(percentile) {
    let percentileRange;
    if (percentile == 4) {
      percentileRange = '80% - 100%';
    } else if (percentile == 3) {
      percentileRange = '60% - 79%';
    } else if (percentile == 2) {
      percentileRange = '40% - 59%';
    } else if (percentile == 1) {
      percentileRange = '20% - 39%';
    } else if (percentile == 0) {
      percentileRange = '0% - 19%';
    }
    return percentileRange;
  }

  // Per-form feedback files, read once each per session.
  private feedbackItemsByForm: {[formId: string]: Array<Feedback>} = {};

  /**
   * Every feedback item authored for one form, from `feedback-<formId>.json` (flat name: the
   * service worker precache covers only top-level files), falling back to forms.json for
   * groups not yet migrated.
   */
  public async getFeedbackItems(formId): Promise<Array<Feedback>> {
    if (this.feedbackItemsByForm[formId]) { return this.feedbackItemsByForm[formId]; }
    let items: Array<Feedback> = null;
    try {
      const file = <any>await this.http.get(`./assets/feedback-${formId}.json`).toPromise();
      items = Array.isArray(file) ? file : (file && file.items) || [];
    } catch (e) {
      items = null;   // no file for this form — fall back below
    }
    if (items === null) {
      const forDefs = await this.getFormList();
      const formMetadata: FormMetadata = forDefs.find(form => form.id === formId);
      items = (formMetadata && formMetadata.feedbackItems) || [];
    }
    this.feedbackItemsByForm[formId] = items;
    return items;
  }

  /**
   * The whole feedback file: items plus form-level settings. Caches the promise so concurrent
   * screens cause one fetch; a rejection drops the cache.
   */
  private feedbackFileByForm = {};
  public async getFeedbackFile(formId): Promise<{items: Array<Feedback>, settings: any}> {
    if (!this.feedbackFileByForm[formId]) {
      this.feedbackFileByForm[formId] = this.loadFeedbackFile(formId)
        .catch(e => { delete this.feedbackFileByForm[formId]; throw e; });
    }
    return this.feedbackFileByForm[formId];
  }

  private async loadFeedbackFile(formId): Promise<{items: Array<Feedback>, settings: any}> {
    let file: any = null;
    try {
      file = await this.http.get(`./assets/feedback-${formId}.json`).toPromise();
    } catch (e) {
      // No per-form file: fall back to the copy still inside forms.json, which has no settings.
      return {items: await this.getFeedbackItems(formId), settings: {}};
    }
    const items = Array.isArray(file) ? file : (file && file.items) || [];
    const settings = Array.isArray(file) ? {} : {
      rules: (file && file.rules) || {},
      limits: (file && file.limits) || {},
      trendWindow: file && file.trendWindow,
      // The coach's numbered topics: `[{topic, formItems}]`, in the order every screen shows them.
      topics: file && file.topics
    };
    return {items: <Array<Feedback>>items, settings};
  }

  public async getFeedbackList(percentile, curriculumId, itemId): Promise<Array<Feedback>> {
    const items = await this.getFeedbackItems(curriculumId);
    const bandMatch = item => String(item.percentile) === String(percentile);
    const allBands = item => String(item.percentile) === FEEDBACK_ALL_PERCENTILES;
    const itemMatch = item => item.formItem === itemId;
    const allItems = item => item.formItem === FEEDBACK_ALL_FORM_ITEMS;
    const rank = item => {
      if (itemMatch(item) && bandMatch(item)) { return 0; }
      if (itemMatch(item) && allBands(item)) { return 1; }
      if (allItems(item) && bandMatch(item)) { return 2; }
      if (allItems(item) && allBands(item)) { return 3; }
      return -1;
    };
    return items
      .map(item => ({item, r: rank(item)}))
      .filter(x => x.r !== -1)
      .sort((a, b) => a.r - b.r)
      .map(x => {
        // The author's message may interpolate response variables; templating is per-read.
        const copy = <Feedback>{...(x.item as any)};
        try { copy.message = eval('`' + copy.message + '`'); } catch (e) {}
        return copy;
      });
  }

  public async getFeedback(percentile, curriculumId, itemId) {
    const matches = await this.getFeedbackList(percentile, curriculumId, itemId);
    if (matches.length) { return matches[0]; }
    const feedback = new Feedback();
    feedback.percentile = percentile;
    feedback.message = 'No feedback available for this percentile.';
    return feedback;
  }
}
