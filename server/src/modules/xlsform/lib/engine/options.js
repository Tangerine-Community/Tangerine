// The choices a person can make for a conversion, as pure data. Moved from the
// standalone review.js so the server can validate a review against the same
// lists the screen offers. No DOM here.
//
// Callers: the xlsform import route (validates review choices); options.spec.js.

// The elements the Tangerine editor claims (tangy-form-editor/widget/*.js
// claimElement). Restricted to these so a converted form is still editable in
// the editor afterwards. Not tangy-template: tangy-form evaluates its content as
// a JS template literal, and a workbook's labels would reach it as code.
const EDITOR_ELEMENTS = [
  'tangy-input', 'tangy-keyboard-input', 'tangy-radio-buttons', 'tangy-radio-blocks',
  'tangy-checkbox', 'tangy-checkboxes', 'tangy-select', 'tangy-consent',
  'tangy-timed', 'tangy-untimed-grid', 'tangy-box', 'tangy-prompt-box',
  'tangy-gps', 'tangy-location', 'tangy-gate', 'tangy-qr', 'tangy-signature',
  'tangy-photo-capture', 'tangy-video-capture', 'tangy-audio-recording',
  'tangy-audio-playback', 'tangy-acasi', 'tangy-partial-date', 'tangy-toggle',
  'tangy-eftouch'
]

// The elements that take grid settings.
const GRID_ELEMENTS = ['tangy-timed', 'tangy-untimed-grid']

// The per-question grid settings a review can set (review.js grid panel).
const GRID_FIELDS = ['columns', 'duration', 'autoStop', 'autoStopMode']

// How a multilingual workbook is written out. One choice for the whole form.
const LANG_MODES = [
  {
    id: 'tlang',
    label: 'Tangerine translation elements',
    hint: 'One &lt;t-lang&gt; per language; the tablet shows the one it is set to.'
  },
  {
    id: 'single',
    label: 'One language, as plain text',
    hint: 'The others are dropped. No translation files needed.'
  },
  {
    id: 'all',
    label: 'Every language, as plain text',
    hint: 'One per line, together on screen, the way a bilingual paper form reads.'
  }
]

module.exports = { EDITOR_ELEMENTS, GRID_ELEMENTS, GRID_FIELDS, LANG_MODES }
