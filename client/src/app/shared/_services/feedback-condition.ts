/**
 * Evaluates an authored feedback condition against one response, with no Angular, HTTP or DOM, so a
 * live store and a stored response document give the same verdict (one implementation, not two).
 * Not tangy-form's helpers: its `isChecked` throws for names outside the current item.
 */

/** One input, in the shape both the tangy-form store and a saved response hold it. */
export interface FeedbackInput {
  name: string;
  value?: any;
  tagName?: string;
}

/** Every input in a response, by name. */
export interface FeedbackInputs { [name: string]: FeedbackInput; }

/**
 * Flatten `items[].inputs[]` into a lookup; a malformed or absent response gives "no match", never a throw.
 * When a name appears twice the later item wins.
 */
export function inputsFrom(holder: any): FeedbackInputs {
  const map: FeedbackInputs = {};
  const items = (holder && holder.items) || [];
  items.forEach(item => {
    const inputs = (item && item.inputs) || [];
    inputs.forEach(input => {
      if (input && input.name) { map[input.name] = input; }
    });
  });
  return map;
}

/**
 * The value of one input, matching tangy-form's `getValue`: groups give ticked option names,
 * TANGY-RADIO-BUTTONS gives the single chosen string, anything falsy gives ''.
 */
function getValue(inputs: FeedbackInputs, name: string): any {
  const found = inputs[name];
  if (!found) { return ''; }
  let value: any = '';
  const raw = found.value;
  if (raw && typeof raw === 'object' && typeof (<any>raw).forEach === 'function') {
    const picked = [];
    (<any>raw).forEach(sub => { if (sub && sub.value) { picked.push(sub.name); } });
    value = picked;
  } else if (raw !== undefined) {
    value = raw;
  }
  if (found.tagName === 'TANGY-RADIO-BUTTONS' && Array.isArray(value)) {
    value = value.length > 0 ? value[0] : '';
  }
  if (!value) { value = ''; }
  return value;
}

/**
 * Whether a checkbox is ticked; false (not a throw) for a name absent from the response,
 * so a question removed by a skip rule cannot break the summary.
 */
function isChecked(inputs: FeedbackInputs, name: string): boolean {
  const found = inputs[name];
  return !!found && found.value === 'on';
}

/** Whether a question was answered at all. An untouched group counts as unanswered. */
function hasValue(inputs: FeedbackInputs, name: string): boolean {
  const value = getValue(inputs, name);
  return Array.isArray(value) ? value.length > 0 : value !== '';
}

/**
 * Evaluate one authored condition. Never throws; any error, or a blank condition, is "no match".
 * Scope is read-only (`getValue`, `isChecked`, `notChecked`, `hasValue`); navigation helpers must stay out.
 */
export function evaluateCondition(expression: string, inputs: FeedbackInputs): boolean {
  if (!expression || !String(expression).trim()) { return false; }
  try {
    // new Function, not eval: the expression gets exactly the scope named here and cannot
    // reach this module's locals, unlike the message templating in FeedbackService.
    const fn = new Function('getValue', 'isChecked', 'notChecked', 'hasValue',
      'return (' + expression + ');');
    return !!fn(
      (name: string) => getValue(inputs, name),
      (name: string) => isChecked(inputs, name),
      (name: string) => !isChecked(inputs, name),
      (name: string) => hasValue(inputs, name)
    );
  } catch (e) {
    return false;
  }
}
