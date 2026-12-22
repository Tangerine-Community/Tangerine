import { FeedbackService } from './feedback.service';

/**
 * The feedback core, lifted out of DashboardService. Pinned: `percentile` is compared with `String()` on both sides;
 * all four scopes are returned ranked; the message is eval'd against the method's own local scope (renaming a local
 * changes interpolation). No TestBed: an HttpClient stub is enough.
 */

/** Minimal stand-in for HttpClient: one canned response per URL, and a record of what was asked. */
class FakeHttp {
  public requested: string[] = [];
  constructor(private routes: {[url: string]: any}) {}
  get(url: string, _options?: any) {
    this.requested.push(url);
    const has = Object.prototype.hasOwnProperty.call(this.routes, url);
    const value = this.routes[url];
    return {
      toPromise: () => has
        ? Promise.resolve(value)
        : Promise.reject(new Error(`404 ${url}`))
    };
  }
}

const svc = (routes: {[url: string]: any}) => {
  const http = new FakeHttp(routes);
  return { service: new FeedbackService(<any>http), http };
};

const FEEDBACK_URL = './assets/feedback-form-obs.json';
const FORMS_URL = './assets/forms.json';

describe('FeedbackService', () => {

  describe('calculatePercentile', () => {
    const { service } = svc({});

    it('bands a score into the legacy five', () => {
      expect(service.calculatePercentile(100)).toBe(4);
      expect(service.calculatePercentile(80)).toBe(4);
      expect(service.calculatePercentile(79)).toBe(3);
      expect(service.calculatePercentile(60)).toBe(3);
      expect(service.calculatePercentile(59)).toBe(2);
      expect(service.calculatePercentile(40)).toBe(2);
      expect(service.calculatePercentile(39)).toBe(1);
      expect(service.calculatePercentile(20)).toBe(1);
      expect(service.calculatePercentile(19)).toBe(0);
      expect(service.calculatePercentile(0)).toBe(0);
    });

    it('sends anything unscoreable to band 0 rather than undefined', () => {
      // The final `else` catches these. Coach's binary case leans on it: an unanswered
      // question yields no score at all and must still resolve to the lowest band.
      expect(service.calculatePercentile(undefined)).toBe(0);
      expect(service.calculatePercentile(NaN)).toBe(0);
      expect(service.calculatePercentile(-1)).toBe(0);
    });
  });

  describe('calculatePercentileRange', () => {
    const { service } = svc({});

    it('labels each band', () => {
      expect(service.calculatePercentileRange(4)).toBe('80% - 100%');
      expect(service.calculatePercentileRange(0)).toBe('0% - 19%');
    });

    it('returns undefined for a band that is not one of the five', () => {
      expect(service.calculatePercentileRange('all')).toBeUndefined();
      expect(service.calculatePercentileRange(9)).toBeUndefined();
    });
  });

  describe('getFeedbackItems', () => {

    it('reads a bare array', async () => {
      const { service } = svc({ [FEEDBACK_URL]: [{ id: 'a' }] });
      expect(await service.getFeedbackItems('form-obs')).toEqual(<any>[{ id: 'a' }]);
    });

    it('reads the {formId, items} wrapper the editor writes', async () => {
      const { service } = svc({ [FEEDBACK_URL]: { formId: 'form-obs', items: [{ id: 'a' }] } });
      expect(await service.getFeedbackItems('form-obs')).toEqual(<any>[{ id: 'a' }]);
    });

    it('falls back to forms.json feedbackItems when no file exists', async () => {
      // Un-migrated groups keep items inside forms.json. Both are never read for the same
      // form: the migration and the editor each clear the forms.json copy as they write.
      const { service } = svc({
        [FORMS_URL]: [{ id: 'form-obs', feedbackItems: [{ id: 'legacy' }] }]
      });
      expect(await service.getFeedbackItems('form-obs')).toEqual(<any>[{ id: 'legacy' }]);
    });

    it('yields an empty list when neither source has the form', async () => {
      const { service } = svc({ [FORMS_URL]: [{ id: 'other-form' }] });
      expect(await service.getFeedbackItems('form-obs')).toEqual([]);
    });

    it('reads each form once per session, including a form with no feedback', async () => {
      // The cache stores [] too, so a missing file is a permanent negative for the session
      // rather than a request on every render. The Coach summary re-renders on every open.
      const { service, http } = svc({ [FORMS_URL]: [] });
      await service.getFeedbackItems('form-obs');
      await service.getFeedbackItems('form-obs');
      expect(http.requested.filter(u => u === FEEDBACK_URL).length).toBe(1);
    });
  });

  describe('getFeedbackFile', () => {

    // The numbered topics travel with the file, beside rules and limits, so the coach screens can
    // order and name them without a release of their own.
    it('carries the file s numbered topics in its settings', async () => {
      const topics = [{ topic: '1. Assessment', formItems: ['Assessing learners'] }];
      const { service } = svc({ [FEEDBACK_URL]: { formId: 'form-obs', items: [{ id: 'a' }], topics } });
      expect((await service.getFeedbackFile('form-obs')).settings.topics).toEqual(topics);
    });

    it('has no topics for a file that names none', async () => {
      const { service } = svc({ [FEEDBACK_URL]: { formId: 'form-obs', items: [{ id: 'a' }] } });
      expect((await service.getFeedbackFile('form-obs')).settings.topics).toBeUndefined();
    });
  });

  describe('getFeedbackList', () => {

    const items = [
      { id: 'star-all',   formItem: '*',        percentile: 'all' },
      { id: 'star-band',  formItem: '*',        percentile: 2     },
      { id: 'item-all',   formItem: 'topic-a',  percentile: 'all' },
      { id: 'item-band',  formItem: 'topic-a',  percentile: 2     },
      { id: 'other-item', formItem: 'topic-b',  percentile: 2     },
      { id: 'other-band', formItem: 'topic-a',  percentile: 3     }
    ];

    it('returns all four scopes, most specific first', async () => {
      const { service } = svc({ [FEEDBACK_URL]: items });
      const got = await service.getFeedbackList(2, 'form-obs', 'topic-a');
      expect(got.map(f => f.id)).toEqual(['item-band', 'item-all', 'star-band', 'star-all']);
    });

    it('drops items that match neither the subtask nor the band', async () => {
      const { service } = svc({ [FEEDBACK_URL]: items });
      const got = await service.getFeedbackList(2, 'form-obs', 'topic-a');
      expect(got.map(f => f.id)).not.toContain('other-item');
      expect(got.map(f => f.id)).not.toContain('other-band');
    });

    it('matches a band stored as a string against a band passed as a number', async () => {
      // Real files carry "4". Callers pass 4. Without String() on both sides nothing matches.
      const { service } = svc({
        [FEEDBACK_URL]: [{ id: 'stringy', formItem: 'topic-a', percentile: '4' }]
      });
      const got = await service.getFeedbackList(4, 'form-obs', 'topic-a');
      expect(got.map(f => f.id)).toEqual(['stringy']);
    });

    it('interpolates the message against the method scope, and leaves it alone when that throws',
       async () => {
      // Pins detail 3. `percentile` resolves because it is this method's own parameter;
      // `noSuchName` throws ReferenceError, the bare catch swallows it, and the assignment
      // never lands so the raw text survives. Both halves must stay true after the move.
      const { service } = svc({
        [FEEDBACK_URL]: [
          { id: 'ok',    formItem: '*', percentile: 'all', message: 'Band ${percentile}.' },
          { id: 'broke', formItem: '*', percentile: 'all', message: 'Hi ${noSuchName}.' }
        ]
      });
      const got = await service.getFeedbackList(3, 'form-obs', 'anything');
      expect(got.find(f => f.id === 'ok').message).toBe('Band 3.');
      expect(got.find(f => f.id === 'broke').message).toBe('Hi ${noSuchName}.');
    });

    it('does not mutate the cached item when it templates the message', async () => {
      const { service } = svc({
        [FEEDBACK_URL]: [{ id: 'a', formItem: '*', percentile: 'all', message: 'Band ${percentile}.' }]
      });
      await service.getFeedbackList(1, 'form-obs', 'x');
      const second = await service.getFeedbackList(2, 'form-obs', 'x');
      expect(second[0].message).toBe('Band 2.');
    });
  });

  describe('getFeedback', () => {

    it('returns the most specific match', async () => {
      const { service } = svc({
        [FEEDBACK_URL]: [
          { id: 'star', formItem: '*',       percentile: 'all' },
          { id: 'item', formItem: 'topic-a', percentile: 1     }
        ]
      });
      expect((await service.getFeedback(1, 'form-obs', 'topic-a')).id).toBe('item');
    });

    it('always returns an object, with a placeholder message, when nothing matches', async () => {
      // Behaviour relied on by callers that render `.message` straight into the DOM.
      const { service } = svc({ [FEEDBACK_URL]: [] });
      const got = await service.getFeedback(2, 'form-obs', 'topic-a');
      expect(got).toBeTruthy();
      expect(got.percentile).toBe(2);
      expect(got.message).toBe('No feedback available for this percentile.');
    });
  });
});
