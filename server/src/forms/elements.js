/**
 * Custom elements the Tangerine client defines, so the print-out and copy can name, for review, any
 * element a form uses that may render a blank tag on a tablet. Taken from tangy-form 4.51.0 (every `static get is()` and literal
 * `customElements.define`) plus the client's own imports; elements.spec.js fails when
 * client/src/polyfills.ts imports an input this list lacks.
 *
 * ponytail: static list, can lag a tangy-form upgrade; derive it from the client build if that bites.
 * A group's own custom-scripts.js or custom-app elements are not known here, so they are listed, not refused.
 */
const ELEMENTS = new Set([
  'tangy-form', 'tangy-form-item', 'tangy-complete-button', 'tangy-template', 'tangy-overlay',
  'tangy-list', 'tangy-list-item', 'tangy-input-group', 'tangy-input-groups',
  'tangy-acasi', 'tangy-audio-playback', 'tangy-audio-recording', 'tangy-audio-recording-nlp', 'tangy-box',
  'tangy-checkbox', 'tangy-checkboxes', 'tangy-checkboxes-dynamic', 'tangy-consent', 'tangy-eftouch',
  'tangy-ethio-date', 'tangy-gate', 'tangy-gps', 'tangy-input', 'tangy-keyboard-input', 'tangy-location',
  'tangy-partial-date', 'tangy-photo-capture', 'tangy-prompt-box', 'tangy-qr', 'tangy-radio-block',
  'tangy-radio-blocks', 'tangy-radio-button', 'tangy-radio-buttons', 'tangy-rank', 'tangy-select', 'tangy-signature',
  'tangy-timed', 'tangy-toggle', 'tangy-toggle-button', 'tangy-untimed-grid', 'tangy-video-capture',
  't-lang', 't-number', 't-t', 't-translate', 'date-carousel',
  'dom-if', 'dom-repeat', 'dom-bind', 'array-selector', 'custom-style'
])
// Polymer element families tangy-form ships with (paper-button, iron-icon, ...).
const PREFIXES = ['paper-', 'iron-']

const isRegisteredElement = (name) => ELEMENTS.has(name) || PREFIXES.some(p => name.startsWith(p))

module.exports = { isRegisteredElement }
