import { FeedbackEditorComponent } from './feedback-editor.component';
import { FEEDBACK_ALL_PERCENTILES } from './feedback';

/**
 * The Feedback editor's authoring rules, tested on the component directly (no TestBed: it is pure
 * decision-making and the injector would drag in MatDialog, the router and HttpClient).
 */

function makeComponent(coachProperties: any = null) {
  const service = <any>{ getFeedback: () => ({}), getItems: async () => [], saveSettings: async () => {} };
  const component = new FeedbackEditorComponent(service, <any>{}, <any>{}, <any>{}, <any>{});
  component.coachProperties = coachProperties;
  return component;
}

// Presence is the whole signal: the block gates the module per group, and nothing inside it
// decides anything on this screen.
const COACH = {};

describe('FeedbackEditorComponent authoring rules', () => {

  describe('what may be saved', () => {

    it('refuses an item with no subtask', () => {
      const component = makeComponent();
      component.formItem = '';
      component.percentile = 2;
      expect(component.canSave()).toBe(false);
    });

    it('refuses a Teach item with a subtask but no band', () => {
      const component = makeComponent();
      component.formItem = 'item-1';
      component.percentile = null;
      expect(component.canSave()).toBe(false);
    });

    it('accepts a Teach item with a subtask and a band', () => {
      const component = makeComponent();
      component.formItem = 'item-1';
      component.percentile = 0;
      expect(component.canSave()).toBe(true);
    });

    // A coach message fires on a condition over the answers, so it has no score to band. The
    // band stays available for a coach item that wants one, but it stops being what makes the
    // item valid.
    it('accepts a coach item with a condition and no band', () => {
      const component = makeComponent(COACH);
      component.formItem = 'grouping-strategies';
      component.percentile = null;
      component.condition = "getValue('q1') === 'yes'";
      expect(component.canSave()).toBe(true);
    });

    it('still refuses a coach item with neither a band nor a condition', () => {
      const component = makeComponent(COACH);
      component.formItem = 'grouping-strategies';
      component.percentile = null;
      component.condition = '   ';
      expect(component.canSave()).toBe(false);
    });

  });

  describe('which bands are offered', () => {

    // Teach: one message per (subtask, band, kind), so a band already spoken for disappears.
    it('withholds a band Teach has already used for this subtask and kind', () => {
      const component = makeComponent();
      component.tag = 'lesson';
      component.feedbackItems = <any>[
        {id: 'a', formItem: 'item-1', percentile: 2, tag: 'lesson'}
      ];
      component.changeFormItem('item-1');
      expect(component.percentileOptions.map(o => o.id)).not.toContain('2');
    });

    // Coach: a topic carries a praise AND its tip counterpart, and several of each as conditions
    // discriminate between them. Capping a topic at one message per band would make the per-topic
    // progression line impossible to author.
    it('offers every band to a coach group however many items share the topic', () => {
      const component = makeComponent(COACH);
      component.tag = 'tip';
      component.feedbackItems = <any>[
        {id: 'a', formItem: 'grouping-strategies', percentile: 2, tag: 'tip'},
        {id: 'b', formItem: 'grouping-strategies', percentile: FEEDBACK_ALL_PERCENTILES, tag: 'tip'}
      ];
      component.changeFormItem('grouping-strategies');
      const ids = component.percentileOptions.map(o => o.id);
      expect(ids).toContain('2');
      expect(ids).toContain(FEEDBACK_ALL_PERCENTILES);
      expect(component.allInUse).toBe(false);
    });

  });

  describe('which kinds are offered', () => {

    it('offers Teach the built-in kinds', () => {
      expect(makeComponent().tagOptions.map(o => o.id)).toEqual(['activity', 'lesson', 'other']);
    });

    it('offers a coach group the coach kinds', () => {
      expect(makeComponent(COACH).tagOptions.map(o => o.id)).toEqual(['praise', 'tip', 'other']);
    });

    // Regression test for a hang: the *ngFor loops read tagOptions, so a per-call array re-renders forever.
    // Also, defaulting to 'lesson' would tag items with a kind the group lacks.
    it('returns the SAME array each time, because the template iterates it', () => {
      const coach = makeComponent(COACH);
      expect(coach.tagOptions).toBe(coach.tagOptions);
      const teach = makeComponent();
      expect(teach.tagOptions).toBe(teach.tagOptions);
    });

    it('defaults the kind to the first one on offer', () => {
      expect(makeComponent(COACH).defaultTag()).toBe('praise');
      expect(makeComponent().defaultTag()).toBe('lesson');   // Teach, unchanged
    });

  });

  /**
   * A coach topic is free text (not a subtask) and keys praise/tip pairing, so the screen offers back
   * the topics the form already uses to avoid case-variant duplicates.
   */
  describe('which topics are suggested', () => {

    function withItems(items) {
      const component = makeComponent(COACH);
      component.formItems = [];
      component.feedbackService.getItems = async () => items;
      return component;
    }

    it('offers every topic already used in this form, once each and in order', async () => {
      const component = withItems([
        {id: 'a', formItem: 'pacing'},
        {id: 'b', formItem: 'grouping'},
        {id: 'c', formItem: 'pacing'}
      ]);
      await (<any>component).getFeedbackList();
      expect(component.knownTopics).toEqual(['grouping', 'pacing']);
    });

    it('offers nothing rather than a blank suggestion when an item has no topic', async () => {
      const component = withItems([{id: 'a', formItem: ''}, {id: 'b'}]);
      await (<any>component).getFeedbackList();
      expect(component.knownTopics).toEqual([]);
    });

  });

  // Each id here is a predicate the selection pipeline looks up by name, so a typo in one is a
  // switch that saves fine and then does nothing.
  /**
   * "Messages in total" is required: it is also the form's message-box count, so blank would desync them.
   */
  describe('saving the settings', () => {

    function coachWith(limits: any) {
      const component = makeComponent(COACH);
      component.groupName = 'group-1';
      component.formId = 'observation';
      component.limits = limits;
      const service = (<any>component).feedbackService;
      service.saveSettings = jasmine.createSpy('saveSettings').and.resolveTo(undefined);
      service.fitSummarySlots = jasmine.createSpy('fitSummarySlots').and.resolveTo(true);
      return {component, service};
    }

    it('refuses to save without a total, and says so', async () => {
      const {component, service} = coachWith({praise: 2});
      await component.saveSettings();
      expect(service.saveSettings).not.toHaveBeenCalled();
      expect(service.fitSummarySlots).not.toHaveBeenCalled();
      expect(component.settingsSaved).toBe(false);
      expect(component.settingsError).toBeTruthy();
    });

    it('refuses a total of zero', async () => {
      const {component, service} = coachWith({total: 0});
      await component.saveSettings();
      expect(service.saveSettings).not.toHaveBeenCalled();
    });

    // The admit case: a valid total saves the settings AND fits the form's boxes to it.
    it('saves the settings and fits the form to the total', async () => {
      const {component, service} = coachWith({total: 4, praise: 2, tip: 3});
      await component.saveSettings();
      expect(service.saveSettings).toHaveBeenCalledWith('group-1', 'observation', component.rules,
        {total: 4, praise: 2, tip: 3});
      expect(service.fitSummarySlots).toHaveBeenCalledWith('group-1', 'observation', 4);
      expect(component.settingsSaved).toBe(true);
      expect(component.settingsError).toBe('');
    });

    // A form another author has open refuses the write. The settings are already saved, so say
    // exactly which half did not happen.
    it('reports a form that could not be updated without hiding the saved settings', async () => {
      const {component, service} = coachWith({total: 4});
      service.fitSummarySlots.and.rejectWith({status: 409});
      await component.saveSettings();
      expect(service.saveSettings).toHaveBeenCalled();
      expect(component.settingsSaved).toBe(true);
      expect(component.settingsError).toContain('message boxes');
    });

  });

  describe('which history rules are offered', () => {

    it('offers the two history rules, the tip floor and the settled-praise hold', () => {
      expect(makeComponent(COACH).ruleOptions.map(rule => rule.id))
        .toEqual(['regression', 'unresolved', 'minTip', 'settledPraise']);
    });

  });

});
