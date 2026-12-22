import { evaluateCondition, inputsFrom } from './feedback-condition';

/**
 * Evaluating an authored feedback condition against one response.
 * Does not reuse TangyFormItemHelpers (isChecked throws outside the current item); the last block
 * checks live-store and saved-document fixtures give the same answer.
 */

/** An input as both the tangy-form store and a saved response hold it. */
const input = (name: string, value: any, tagName = 'TANGY-INPUT') => ({ name, value, tagName });

/** A checkbox group's value: option rows, `value` truthy when ticked. */
const options = (picked: {[name: string]: boolean}) =>
  Object.keys(picked).map(name => ({ name, value: picked[name] ? 'on' : '' }));

describe('feedback-condition', () => {

  describe('getValue', () => {

    it('reads a plain value', () => {
      const inputs = inputsFrom({ items: [{ inputs: [input('q1', 'yes')] }] });
      expect(evaluateCondition(`getValue('q1') === 'yes'`, inputs)).toBe(true);
    });

    it('reads across items, not just the one asking', () => {
      // The whole reason for a custom scope: a summary item asks about page 1.
      const inputs = inputsFrom({ items: [
        { inputs: [input('q1', 'yes')] },
        { inputs: [input('q2', 'rarely')] }
      ]});
      expect(evaluateCondition(`getValue('q1') === 'yes' && getValue('q2') === 'rarely'`, inputs))
        .toBe(true);
    });

    it('returns the ticked option names for a checkbox group', () => {
      const inputs = inputsFrom({ items: [{ inputs: [
        input('aids', options({ cards: true, chart: false, blocks: true }), 'TANGY-CHECKBOXES')
      ] }] });
      expect(evaluateCondition(`getValue('aids').join(',') === 'cards,blocks'`, inputs)).toBe(true);
    });

    it('collapses a radio group to the single chosen value', () => {
      // TANGY-RADIO-BUTTONS is special-cased in tangy-form and must stay special-cased here,
      // or every authored `getValue('x') === 'daily'` silently compares against an array.
      const inputs = inputsFrom({ items: [{ inputs: [
        input('often', options({ daily: true }), 'TANGY-RADIO-BUTTONS')
      ] }] });
      expect(evaluateCondition(`getValue('often') === 'daily'`, inputs)).toBe(true);
    });

    it('gives an unanswered radio group the empty string, not an empty array', () => {
      const inputs = inputsFrom({ items: [{ inputs: [
        input('often', options({ daily: false }), 'TANGY-RADIO-BUTTONS')
      ] }] });
      expect(evaluateCondition(`getValue('often') === ''`, inputs)).toBe(true);
    });

    it('returns the empty string for a name that is not in the response', () => {
      const inputs = inputsFrom({ items: [{ inputs: [input('q1', 'yes')] }] });
      expect(evaluateCondition(`getValue('nope') === ''`, inputs)).toBe(true);
    });

    it('flattens null, undefined and false to the empty string', () => {
      const inputs = inputsFrom({ items: [{ inputs: [
        input('a', null), input('b', undefined), input('c', false)
      ] }] });
      expect(evaluateCondition(`getValue('a') === '' && getValue('b') === '' && getValue('c') === ''`,
        inputs)).toBe(true);
    });
  });

  describe('isChecked', () => {

    it('is true only for a value of "on"', () => {
      const inputs = inputsFrom({ items: [{ inputs: [
        input('yes', 'on', 'TANGY-CHECKBOX'), input('no', '', 'TANGY-CHECKBOX')
      ] }] });
      expect(evaluateCondition(`isChecked('yes')`, inputs)).toBe(true);
      expect(evaluateCondition(`isChecked('no')`, inputs)).toBe(false);
      expect(evaluateCondition(`notChecked('no')`, inputs)).toBe(true);
    });

    it('answers false for an unknown name instead of throwing', () => {
      // THE deliberate divergence from tangy-form, whose isChecked does
      // `.find(...).value` with no guard and throws a TypeError here. An author must be able
      // to reference a question that a skip rule removed from this particular response.
      const inputs = inputsFrom({ items: [{ inputs: [input('q1', 'yes')] }] });
      expect(() => evaluateCondition(`isChecked('nope')`, inputs)).not.toThrow();
      expect(evaluateCondition(`isChecked('nope')`, inputs)).toBe(false);
      expect(evaluateCondition(`notChecked('nope')`, inputs)).toBe(true);
    });
  });

  describe('the scope an author gets', () => {

    it('offers hasValue for "was this answered at all"', () => {
      const inputs = inputsFrom({ items: [{ inputs: [input('a', 'x'), input('b', '')] }] });
      expect(evaluateCondition(`hasValue('a') && !hasValue('b')`, inputs)).toBe(true);
    });

    it('withholds every mutator, so a condition cannot drive the form', () => {
      // A condition is asked, not run. inputHide / skip / goTo are absent, so an expression
      // reaching for one throws and fails closed rather than navigating the coach's form.
      const inputs = inputsFrom({ items: [{ inputs: [input('q1', 'yes')] }] });
      expect(evaluateCondition(`inputHide('q1')`, inputs)).toBe(false);
      expect(evaluateCondition(`goToEnd()`, inputs)).toBe(false);
      expect(evaluateCondition(`skip('q1')`, inputs)).toBe(false);
    });

    it('fails closed on a broken expression rather than breaking the summary', () => {
      const inputs = inputsFrom({ items: [{ inputs: [input('q1', 'yes')] }] });
      expect(() => evaluateCondition(`this is not javascript`, inputs)).not.toThrow();
      expect(evaluateCondition(`this is not javascript`, inputs)).toBe(false);
      expect(evaluateCondition(`getValue('q1'`, inputs)).toBe(false);
    });

    it('treats an empty or absent condition as no condition, which is not a match', () => {
      const inputs = inputsFrom({ items: [{ inputs: [input('q1', 'yes')] }] });
      expect(evaluateCondition('', inputs)).toBe(false);
      expect(evaluateCondition(null, inputs)).toBe(false);
      expect(evaluateCondition(undefined, inputs)).toBe(false);
    });

    it('coerces a truthy non-boolean result to true', () => {
      const inputs = inputsFrom({ items: [{ inputs: [input('q1', 'yes')] }] });
      expect(evaluateCondition(`getValue('q1')`, inputs)).toBe(true);
      expect(evaluateCondition(`getValue('nope')`, inputs)).toBe(false);
    });
  });

  describe('inputsFrom tolerates a malformed response', () => {

    it('survives a missing items array, and an item with no inputs', () => {
      expect(() => inputsFrom(null)).not.toThrow();
      expect(() => inputsFrom({})).not.toThrow();
      expect(() => inputsFrom({ items: [{}, { inputs: null }] })).not.toThrow();
      expect(evaluateCondition(`getValue('q1') === ''`, inputsFrom(null))).toBe(true);
    });

    it('lets a later item win a duplicated input name', () => {
      // Names should be unique across a form; when they are not, the store's own flattening
      // order decides, and the last one read wins. Pinned so it is a decision, not a surprise.
      const inputs = inputsFrom({ items: [
        { inputs: [input('q1', 'first')] },
        { inputs: [input('q1', 'second')] }
      ]});
      expect(evaluateCondition(`getValue('q1') === 'second'`, inputs)).toBe(true);
    });
  });

  describe('the live form and the saved response agree', () => {

    // The same visit, held two ways. A tangy-form store state and the response document it
    // serialises to carry items[].inputs[] identically -- which is what lets one adapter serve
    // both, and one evaluator answer for both.
    const liveStoreState = {
      form: { id: 'form-obs' },
      items: [
        { id: 'page1', inputs: [
          input('grouped', '', 'TANGY-CHECKBOX'),
          input('often', options({ rarely: true }), 'TANGY-RADIO-BUTTONS')
        ]},
        { id: 'page2', inputs: [
          input('aids', options({ cards: false, chart: true }), 'TANGY-CHECKBOXES')
        ]}
      ]
    };

    const savedResponseDoc = {
      _id: 'r1',
      collection: 'TangyFormResponse',
      complete: true,
      form: { id: 'form-obs' },
      items: [
        { id: 'page1', inputs: [
          input('grouped', '', 'TANGY-CHECKBOX'),
          input('often', options({ rarely: true }), 'TANGY-RADIO-BUTTONS')
        ]},
        { id: 'page2', inputs: [
          input('aids', options({ cards: false, chart: true }), 'TANGY-CHECKBOXES')
        ]}
      ]
    };

    const conditions = [
      `notChecked('grouped') && getValue('often') === 'rarely'`,
      `isChecked('grouped')`,
      `getValue('aids').indexOf('chart') !== -1`,
      `getValue('aids').indexOf('cards') !== -1`,
      `hasValue('often') && !hasValue('grouped')`,
      `getValue('missing') === ''`
    ];

    conditions.forEach(condition => {
      it(`agrees on: ${condition}`, () => {
        const live = evaluateCondition(condition, inputsFrom(liveStoreState));
        const saved = evaluateCondition(condition, inputsFrom(savedResponseDoc));
        expect(saved).toBe(live);
      });
    });

    it('gets these particular answers right, not merely the same answer twice', () => {
      // Agreement is worthless if both sides are wrong. Pin the verdicts themselves.
      const inputs = inputsFrom(savedResponseDoc);
      expect(evaluateCondition(conditions[0], inputs)).toBe(true);
      expect(evaluateCondition(conditions[1], inputs)).toBe(false);
      expect(evaluateCondition(conditions[2], inputs)).toBe(true);
      expect(evaluateCondition(conditions[3], inputs)).toBe(false);
    });
  });
});
