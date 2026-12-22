import { fitSummarySlots, slotCount } from './summary-slots';

/**
 * The coach summary item holds one message box per shortlist slot, and the number of boxes is the
 * number of messages a coach can be offered. These specs pin the edit that makes the form hold
 * exactly the "Messages in total" the author typed.
 */

const slot = (n: number, label = 'What did you agree?') => `
      <tangy-box name="feedback_${n}_slot" class="" style="">
      <tangy-input name="feedback_${n}_topic"></tangy-input>
      <tangy-input name="feedback_${n}_id"></tangy-input>
      <tangy-input name="feedback_${n}_tag"></tangy-input>
      <tangy-checkbox name="feedback_${n}_discussed" label=""></tangy-checkbox>
      <tangy-input name="feedback_${n}_comment" label="${label}"></tangy-input>
    </tangy-box>
    `;

const VISIT = `
  <tangy-form-item id="visit" title="Visit" on-open="if(a > b){ c() }">
    <template>
      <tangy-input name="visit_date" type="date"></tangy-input>
    </template>
  </tangy-form-item>`;

function form(slots: number, opts: {label?: string, summary?: boolean} = {}) {
  const boxes = Array.from({length: slots}, (_, i) => slot(i + 1, opts.label)).join('');
  const summary = opts.summary === false ? '' : ' summary';
  return `<tangy-form id="observation" title="Classroom observation">${VISIT}
  <tangy-form-item id="feedback" title="Feedback"${summary}
    on-open="window.coach.buildSummary()">
    <template>
      <tangy-box name=""><p>Tick what you discussed with the teacher.</p></tangy-box>
    ${boxes}
    </template>
  </tangy-form-item>
</tangy-form>`;
}

function slotNames(html: string): Array<string> {
  return (html.match(/name="feedback_\d+_slot"/g) || []).map(m => m.replace(/name="|"/g, ''));
}

describe('fitSummarySlots', () => {

  it('adds boxes up to the total, numbered on from the last one', () => {
    const out = fitSummarySlots(form(3), 5);
    expect(slotNames(out)).toEqual(
      ['feedback_1_slot', 'feedback_2_slot', 'feedback_3_slot', 'feedback_4_slot', 'feedback_5_slot']);
    ['topic', 'id', 'tag', 'discussed', 'comment']
      .forEach(field => expect(out).toContain(`name="feedback_5_${field}"`));
  });

  // The Swahili form's comment box says "Mlikubaliana nini"; a new box copied from a canonical
  // English one would put English into a Swahili form.
  it('copies the last box, so a new box keeps the form s own language', () => {
    const out = fitSummarySlots(form(1, {label: 'Mlikubaliana nini'}), 2);
    expect(out).toContain('<tangy-input name="feedback_2_comment" label="Mlikubaliana nini">');
    expect(out).not.toContain('What did you agree?');
  });

  it('removes the highest-numbered boxes down to the total', () => {
    const out = fitSummarySlots(form(4), 2);
    expect(slotNames(out)).toEqual(['feedback_1_slot', 'feedback_2_slot']);
    expect(out).not.toContain('feedback_3_');
    expect(out).not.toContain('feedback_4_');
  });

  it('leaves the form byte for byte alone when the count already matches', () => {
    const html = form(3);
    expect(fitSummarySlots(html, 3)).toBe(html);
  });

  // Only the summary item is edited: every other item, and the rest of the file, is untouched.
  it('touches nothing outside the summary item', () => {
    const out = fitSummarySlots(form(3), 4);
    expect(out.startsWith(`<tangy-form id="observation" title="Classroom observation">${VISIT}`)).toBe(true);
    expect(out).toContain('on-open="if(a > b){ c() }"');
    expect(out).toContain('<p>Tick what you discussed with the teacher.</p>');
  });

  it('creates a summary item with the hook and the boxes when the form has none', () => {
    const out = fitSummarySlots(`<tangy-form id="f">${VISIT}\n</tangy-form>`, 3);
    const template = document.createElement('template');
    template.innerHTML = out;
    const item = template.content.querySelector('tangy-form-item[summary]');
    expect(item).not.toBeNull();
    expect(item.getAttribute('on-open')).toBe('window.coach.buildSummary()');
    expect(slotCount(out)).toBe(3);
    // Every item's children must sit inside <template>, or the next editor save empties it.
    expect(item.querySelector('template')).not.toBeNull();
    expect(slotNames(item.querySelector('template').innerHTML).length).toBe(3);
    expect(out.indexOf('</tangy-form>')).toBeGreaterThan(out.indexOf('summary'));
  });

  // An item named "feedback" that is NOT marked summary is somebody else's; it is not the one to
  // fill, and a second item must not take its id.
  it('does not reuse an unmarked item, nor its id', () => {
    const out = fitSummarySlots(form(2, {summary: false}), 3);
    const template = document.createElement('template');
    template.innerHTML = out;
    const summary = template.content.querySelector('tangy-form-item[summary]');
    expect(summary).not.toBeNull();
    expect(summary.id).not.toBe('feedback');
  });

  // - An HTML comment in a form definition is destructive: the editor's parser drops it and
  // everything after it inside the same template.
  it('never writes an HTML comment', () => {
    expect(fitSummarySlots(`<tangy-form id="f">${VISIT}\n</tangy-form>`, 2)).not.toContain('<!--');
    expect(fitSummarySlots(form(1), 3)).not.toContain('<!--');
  });

  it('keeps CRLF line endings in a CRLF file', () => {
    const out = fitSummarySlots(form(2).replace(/\n/g, '\r\n'), 3);
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('refuses a total below one rather than emptying the summary', () => {
    const html = form(3);
    expect(() => fitSummarySlots(html, 0)).toThrow();
    expect(() => fitSummarySlots(html, <any>null)).toThrow();
  });

});
