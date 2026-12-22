/**
 * Helpers giving the print screens an inert copy of a form (so its hooks and scripts never run in the editor
 * session) and the hooks as text. Kept outside the components so a jest spec can run them.
 */
const isLogicAttribute = (name: string) => /^on/i.test(name) || /-if$/i.test(name);

function stripLogic(root: Document | DocumentFragment) {
  root.querySelectorAll('script').forEach(el => el.remove());
  root.querySelectorAll('*').forEach(el => {
    Array.from(el.attributes).forEach(a => { if (isLogicAttribute(a.name)) el.removeAttribute(a.name); });
    if (el.tagName === 'TEMPLATE') stripLogic((el as HTMLTemplateElement).content);
  });
}

export function inertFormHtml(formHtml: string, parser: DOMParser = new DOMParser()): string {
  const doc = parser.parseFromString(formHtml, 'text/html');
  stripLogic(doc);
  return doc.body.innerHTML;
}

// What a paper copy writes out under a question or section: its logic (shown, never run) and the
// static validation rules a reviewer needs to see.
const VALIDATION_ATTRIBUTES = ['required', 'pattern', 'min', 'max', 'error-text'];
const isNotedAttribute = (name: string) => isLogicAttribute(name) || VALIDATION_ATTRIBUTES.includes(name.toLowerCase());

// An empty hook (on-change="") says nothing; a bare flag (required) does.
const isEmptyHook = (a: Attr) => isLogicAttribute(a.name) && !a.value.trim();
// Presentation only; everything else on a question is metadata a backup must keep.
const SKIPPED_METADATA = ['name', 'class', 'style'];

function note(doc: Document, title: string, rows: [string, string][], evenIfEmpty = false): HTMLElement | null {
  if (!rows.length && !evenIfEmpty) return null;
  const box = doc.createElement('div');
  box.className = 'tangy-print-logic';
  const heading = doc.createElement('strong');
  heading.textContent = title;
  box.appendChild(heading);
  rows.forEach(([label, text]) => {
    const row = doc.createElement('div');
    const name = doc.createElement('b');
    name.textContent = label;
    const value = doc.createElement('code');
    value.textContent = text;
    row.append(name, ' ', value);
    box.appendChild(row);
  });
  return box;
}

// Form and section boxes: the logic and validation only.
function logicNote(doc: Document, el: Element, title: string): HTMLElement | null {
  return note(doc, title, Array.from(el.attributes)
    .filter(a => isNotedAttribute(a.name) && !isEmptyHook(a))
    .map(a => [a.name, a.value] as [string, string]));
}

// A question box: every attribute it carries (hint, required, disabled, hidden, columns, logic...)
// and its options, which is what the old editor print listed under each question.
function questionNote(doc: Document, el: Element): HTMLElement | null {
  const rows = Array.from(el.attributes)
    .filter(a => !SKIPPED_METADATA.includes(a.name.toLowerCase()) && !isEmptyHook(a))
    .map(a => [a.name, a.value] as [string, string]);
  const options = Array.from(el.children).filter(c => c.tagName === 'OPTION')
    .map(o => `${o.getAttribute('value')} = ${(o.textContent || '').trim()}`);
  if (options.length) rows.push(['options', options.join(', ')]);
  // Every question shows its variable name, even one with no other settings (a plain tangy-box).
  return note(doc, `Variable name: ${el.getAttribute('name')}`, rows, true);
}

function annotate(doc: Document, root: Document | DocumentFragment) {
  root.querySelectorAll('*').forEach(el => {
    if (el.tagName === 'TEMPLATE') { annotate(doc, (el as HTMLTemplateElement).content); return; }
    if (el.tagName === 'TANGY-FORM' || el.tagName === 'TANGY-FORM-ITEM' || el.closest('.tangy-print-logic')) return;
    const box = el.hasAttribute('name') && el.tagName.startsWith('TANGY-')
      ? questionNote(doc, el)
      : logicNote(doc, el, `Logic: ${el.tagName.toLowerCase()}`);
    if (box) el.after(box);
  });
}

/**
 * Print Content: the form as a paper copy with its logic written out as text. The caller must dispatch
 * tangy-form's OPEN_ALL_ITEMS store action once rendered (no attribute for that).
 */
export function paperFormHtml(formHtml: string, parser: DOMParser = new DOMParser()): string {
  const doc = parser.parseFromString(formHtml, 'text/html');
  annotate(doc, doc);
  doc.querySelectorAll('tangy-form-item').forEach(item => {
    const note = logicNote(doc, item, `Section logic: ${item.getAttribute('title') || item.id}`);
    const template = item.querySelector('template');
    if (note && template) template.content.prepend(note);
  });
  const form = doc.querySelector('tangy-form');
  if (form) {
    const note = logicNote(doc, form, 'Form logic');
    if (note) form.before(note);
  }
  stripLogic(doc);
  return doc.body.innerHTML;
}

const hooksOf = (el: Element) => ({
  onSubmit: el.getAttribute('on-submit'),
  onReSubmit: el.getAttribute('on-resubmit'),
  onChange: el.getAttribute('on-change'),
  onOpen: el.getAttribute('on-open'),
});

export function formHooks(formHtml: string, parser: DOMParser = new DOMParser()) {
  const doc = parser.parseFromString(formHtml, 'text/html');
  const form = doc.querySelector('tangy-form');
  return {
    form: form ? hooksOf(form) : hooksOf(doc.createElement('tangy-form')),
    sections: Array.from(doc.querySelectorAll('tangy-form-item'))
      .map(item => ({ sectionId: item.getAttribute('id'), ...hooksOf(item) })),
  };
}
