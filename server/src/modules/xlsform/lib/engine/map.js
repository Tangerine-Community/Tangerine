// The type table. Single source of truth for both directions -- xlsform/write.js
// and tangerine/write.js both read it, so a mapping is stated once.
//
// `element` is the tangy-form tag. `attrs` are fixed attributes that tag always
// gets. `status` is one of:
//   'mapped'        - a faithful equivalent exists
//   'approximated'  - converts, but loses something; the report says what
//   'unconvertible' - no equivalent; the row is dropped and reported
//
// Element choice is restricted to what the Tangerine editor claims, so a
// converted form stays editable in the editor afterwards.

const UNCONVERTIBLE = 'unconvertible'

const TYPE_MAP = {
  text: { element: 'tangy-input', attrs: { type: 'text' }, status: 'mapped' },
  integer: { element: 'tangy-input', attrs: { type: 'number' }, status: 'mapped', numeric: 'int' },
  decimal: { element: 'tangy-input', attrs: { type: 'number' }, status: 'mapped', numeric: 'float' },
  range: { element: 'tangy-input', attrs: { type: 'number' }, status: 'approximated', numeric: 'float',
    note: 'rendered as a number input; XLSForm slider appearance is not available' },
  date: { element: 'tangy-input', attrs: { type: 'date' }, status: 'mapped' },
  time: { element: 'tangy-input', attrs: { type: 'time' }, status: 'mapped' },
  select_one: { element: 'tangy-radio-buttons', attrs: {}, status: 'mapped' },
  select_multiple: { element: 'tangy-checkboxes', attrs: {}, status: 'mapped' },
  geopoint: { element: 'tangy-gps', attrs: {}, status: 'mapped' },
  image: { element: 'tangy-photo-capture', attrs: {}, status: 'mapped' },
  audio: { element: 'tangy-audio-recording', attrs: {}, status: 'mapped' },
  video: { element: 'tangy-video-capture', attrs: {}, status: 'mapped' },
  barcode: { element: 'tangy-qr', attrs: {}, status: 'mapped' },
  acknowledge: { element: 'tangy-checkbox', attrs: {}, status: 'mapped' },
  // tangy-box is a plain <slot>, so a note's text is its content, not a label.
  // NOT tangy-prompt-box, which extends TangyRadioBlocks -- that is a set of
  // selectable blocks and would turn a read-only note into a question.
  note: { element: 'tangy-box', attrs: {}, status: 'mapped', labelAsContent: true },
  calculate: { element: 'tangy-input', attrs: { type: 'text', hidden: '' }, status: 'mapped' },
  hidden: { element: 'tangy-input', attrs: { type: 'text', hidden: '' }, status: 'mapped' },

  // No equivalent in tangy-form. Reported, never guessed at.
  geotrace: { status: UNCONVERTIBLE, note: 'tangy-gps captures a single point only' },
  geoshape: { status: UNCONVERTIBLE, note: 'tangy-gps captures a single point only' },
  rank: { element: 'tangy-rank', attrs: {}, status: 'mapped' },
  // Wrapped by write.js in a tangy-input-groups.
  begin_repeat: { status: 'approximated', note: 'a repeat becomes tangy-input-groups: answers save as <name>.<copy>.<question>, so a rule reading a question inside it by name finds no copy' },
  end_repeat: { status: 'mapped' },
  // The file travels as a sheet of the workbook; write.js turns it into a location list.
  select_one_from_file: { element: 'tangy-location', attrs: {}, status: 'approximated', note: 'the choice file becomes a new location list named after it: each column is a level, each row a location' },
  select_multiple_from_file: { status: UNCONVERTIBLE, note: 'external choice files are not supported' },
  select_one_external: { status: UNCONVERTIBLE, note: 'external choice files are not supported' },
  'csv-external': { status: UNCONVERTIBLE, note: 'external data files are not supported' },
  'xml-external': { status: UNCONVERTIBLE, note: 'external data files are not supported' },

  // A question matrix: each row is its own question, converted as usual.
  begin_kobomatrix: { status: 'approximated', note: 'question matrix: each row becomes its own radio buttons; the table layout is lost' },
  end_kobomatrix: { status: 'mapped' },
  // Split by write.js into <name>_date and <name>_time.
  dateTime: { status: 'approximated', note: 'a date and time becomes a date input (<name>_date) and a time input (<name>_time)' }
}

// Metadata types collect device/session facts. They carry no visible question,
// so they are dropped silently rather than reported as a conversion failure.
const METADATA_TYPES = new Set([
  'start', 'end', 'today', 'deviceid', 'phonenumber', 'subscriberid',
  'simserial', 'username', 'email', 'audit', 'imei', 'start-geopoint'
])

const GROUP_TYPES = new Set(['begin_group', 'begin group', 'end_group', 'end group'])

// Appearance values that change which element is emitted, rather than just how
// it looks. Everything else in `appearance` is carried to the report.
const APPEARANCE_OVERRIDES = {
  select_one: { minimal: 'tangy-select', autocomplete: 'tangy-select' },
  image: { signature: 'tangy-signature', draw: 'tangy-signature' }
}

// XLSForm writes `select_one listname`; the type cell carries the list name.
// Returns { base, list } with list null for types that take no choice list.
function splitType (rawType) {
  const type = String(rawType || '').trim()
  const m = type.match(/^(select_one|select_multiple|select one|select multiple|rank|select_one_from_file|select_multiple_from_file)\s+(\S+)/)
  if (m) return { base: m[1].replace(/ /g, '_'), list: m[2] }
  return { base: type.replace(/^(begin|end) /, '$1_'), list: null }
}

// A table read by a key from a workbook or a form answers only for its own
// keys: TYPE_MAP.constructor is Object, not an XLSForm type.
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined)

function lookup (rawType) {
  const { base, list } = splitType(rawType)
  if (METADATA_TYPES.has(base)) return { base, list, metadata: true, status: 'metadata' }
  if (GROUP_TYPES.has(base)) return { base, list, group: true, status: 'group' }
  const entry = own(TYPE_MAP, base)
  if (!entry) return { base, list, status: UNCONVERTIBLE, note: `unknown XLSForm type "${base}"` }
  return { base, list, ...entry }
}

// --- the table read backwards, for the export direction --------------------
//
// This cannot be derived from TYPE_MAP: that mapping is many-to-one -- text,
// calculate and hidden all become a tangy-input -- so the way back is stated
// separately and explicitly.
//
// `appearance` is written into the XLSForm appearance column, which is how the
// detail that picked a non-default element survives the trip back.
const ELEMENT_MAP = {
  'tangy-radio-buttons': { type: 'select_one', needsList: true },
  'tangy-select': { type: 'select_one', needsList: true, appearance: 'minimal' },
  'tangy-checkboxes': { type: 'select_multiple', needsList: true },
  'tangy-rank': { type: 'rank', needsList: true },
  'tangy-gps': { type: 'geopoint' },
  'tangy-photo-capture': { type: 'image' },
  'tangy-signature': { type: 'image', appearance: 'signature' },
  'tangy-audio-recording': { type: 'audio' },
  'tangy-video-capture': { type: 'video' },
  'tangy-qr': { type: 'barcode' },
  'tangy-checkbox': { type: 'acknowledge' },
  'tangy-box': { type: 'note', labelFromContent: true },

  // tangy-consent stores the string 'yes' or 'no'. It maps to a select_one with
  // a fixed yes/no list.
  'tangy-consent': {
    type: 'select_one',
    needsList: true,
    synthesisedList: [{ name: 'yes', label: 'Yes' }, { name: 'no', label: 'No' }],
    status: 'approximated',
    note: 'tangy-consent becomes a yes/no select_one; the consent presentation has no XLSForm equivalent'
  },

  // A grid's options are binary buttons numbered 1..n, and its timing and
  // auto-stop settings exist nowhere in XLSForm. The questions survive; the
  // grid behaviour does not, and the report says so.
  'tangy-timed': {
    type: 'select_multiple',
    needsList: true,
    appearance: 'literacy',
    status: 'approximated',
    note: 'tangy-timed becomes a select_multiple; the timer, auto-stop and item numbering have no XLSForm equivalent'
  },
  'tangy-untimed-grid': {
    type: 'select_multiple',
    needsList: true,
    appearance: 'grid',
    status: 'approximated',
    note: 'tangy-untimed-grid becomes a select_multiple; auto-stop and item numbering have no XLSForm equivalent'
  }
}

// tangy-input carries its XLSForm type in its own `type` attribute. integer
// and decimal both emit type="number", so they are told apart by the
// allowed-pattern the forward direction writes -- see tangerine/write.js.
const INPUT_TYPES = { text: 'text', number: 'decimal', date: 'date', time: 'time' }

/**
 * Element tag + attributes -> the XLSForm type to write back.
 * @param {string} tag the tangy-form element name
 * @param {object} attrs its attributes, as node-html-parser hands them back
 */
function reverseLookup (tag, attrs = {}) {
  if (tag === 'tangy-input') {
    // A hidden input is a calculate when it carries one and a plain hidden
    // field otherwise; the caller decides, once it has read the handlers.
    // Authored forms hide one with type="hidden" rather than the attribute.
    const inputType = String(attrs.type || 'text').toLowerCase()
    if (inputType === 'hidden') return { type: 'text', hidden: true }
    const hidden = Object.hasOwn(attrs, 'hidden')
    if (inputType === 'number') {
      const digitsOnly = /^\[0-9\]$/.test(String(attrs['allowed-pattern'] || ''))
      return { type: digitsOnly ? 'integer' : 'decimal', hidden }
    }
    const type = own(INPUT_TYPES, inputType)
    if (!type) {
      return { status: UNCONVERTIBLE, note: 'tangy-input type="' + inputType + '" has no XLSForm equivalent' }
    }
    return { type, hidden }
  }

  const entry = own(ELEMENT_MAP, tag)
  if (!entry) return { status: UNCONVERTIBLE, note: '<' + tag + '> has no XLSForm equivalent' }
  return { ...entry }
}

// XLSForm names start with a letter or underscore and hold only letters,
// digits, _ - and . -- pyxform refuses anything else. Tangerine allows spaces.
const XLS_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/

module.exports = { own, XLS_NAME, UNCONVERTIBLE, TYPE_MAP, METADATA_TYPES, GROUP_TYPES, APPEARANCE_OVERRIDES, splitType, lookup, ELEMENT_MAP, reverseLookup }
