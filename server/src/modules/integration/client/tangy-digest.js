/**
 * `<tangy-digest>` — the integration module's form input.
 *
 * During an observation it shows the teacher's own Teach figures, read from the digest this module
 * delivered, and pre-selects the answer those figures imply. The coach can always override; the
 * stored value is the COACH'S answer, never the digest's number.
 *
 * ⛔ PLAIN HTMLElement, NO IMPORTS, and that is not a style choice.
 *
 * This file ships with the module and is copied into a group's `client/` at install time. Nothing
 * builds it: a release only copies it, and the one webpack build (`group-build.sh`) produces
 * `custom-scripts.js` alone. A bare specifier (`@polymer/polymer/...`) would therefore never
 * resolve, so extending `TangyInputBase` is not available to us.
 *
 * It does not need to. `html-element-props.js:16` serialises any element that declares a static
 * `_props` array, so an ordinary custom element lands in the response document exactly like a
 * Polymer input — which is what carries the value and the metadata through to CSV and MySQL.
 * `tangy-form-item.js:905` guards `validate()` behind `input.validate &&`, so that stays optional,
 * and `:510` rehydrates by assigning `.value`.
 *
 * ⛔ NEVER put an HTML comment in the form that uses this element. The editor's parser drops the
 * comment and everything after it inside the same `<template>` (CLAUDE.md:138).
 *
 * Authoring:
 *
 *   <tangy-digest
 *     name="app_usage"
 *     label="Is the teacher using the app?"
 *     period="week"
 *     location-input="teacher"
 *     target="">
 *     <option value="1">Yes, used</option>
 *     <option value="0">No, not used</option>
 *   </tangy-digest>
 *
 *   period-label    optional. What to call the period on screen, verbatim and NOT through
 *                   `window.t`. Authored per form, so `week4` can read "wiki 4 zilizopita" in the
 *                   Swahili form without a translation key existing for it.
 *   period          `week` | `month` | `current` | `week<N>`. Which column of the digest decides the
 *                   pre-selected answer and is shown in the summary. `current` is the standing
 *                   all-time total. `week4` is a rolling window the DIGEST publishes when its
 *                   pipeline declares `rollingWeeks: [4]` — the element just asks for the column.
 *   location-input  the name of the `tangy-location` whose value carries the school and teacher.
 *                   Optional — with no value the location is found BY SHAPE, because the coach
 *                   form's input is named `teacher`, not `location`, and renaming it has broken a
 *                   hard-coded lookup here before (`coach-summary.js:140-146`).
 *   target          optional. The `name` of another input IN THE SAME `tangy-form-item` to receive
 *                   the same answer — a name, not a selector. An input in another item is in the
 *                   store but not in the DOM, so nothing is written and nothing is reported.
 *                   The answer is converted to the shape that input holds, so any of
 *                   `tangy-input` / `tangy-select` / `tangy-textarea` (the value verbatim),
 *                   `tangy-radio-buttons` / `tangy-checkboxes` (the option whose value matches is
 *                   turned on, the rest off) and `tangy-checkbox` / `tangy-toggle` (`on` for an
 *                   answer of `1`, otherwise off) can be a destination — see `shapeFor`.
 *   hint-text       optional. A line between the question and the figures, where `tangy-input` puts
 *                   its own hint, shown whether or not a digest was found.
 *                   Rendered VERBATIM, not through `window.t` — it is authored per form, so the
 *                   Swahili form carries the Swahili sentence and no translation key is needed.
 *   show            optional. Comma list of figures to put on screen — `evals` (its count) or
 *                   `evals.students` (one named measure). Empty shows everything the digest carries,
 *                   in the pipeline's own input order. A key the digest does not carry is dropped,
 *                   so a form outlives a pipeline that loses an input.
 *   threshold       optional. How many recorded activities (all counts together) pre-select the
 *                   first option. Empty or below 1 means 1, the original "any activity" rule.
 *
 * ⛔ THE ELEMENT HOLDS NO VOCABULARY. Which figures exist and what they are called both come from
 * the digest: the row's keys are the pipeline's input ids, the cell's keys are its aggregate `as`
 * names, and `rollup.meta.labels` carries the captions the definition gave them. Add an input to a
 * pipeline and it appears here with no edit and no release.
 */
(function () {
  const TAG = 'tangy-digest'
  if (window.customElements && window.customElements.get(TAG)) return

  /**
   * Translate through the app's own global when it is present, then through the module's own
   * dictionary, then fall back to the source string.
   *
   * ⛔ THE GROUP WINS. `window.t` is `r => window.translation[r] || r`, so it hands back the key
   * itself when the group has no entry — that, and only that, is the cue to look in
   * `digest-translations.js`. A group that wants its own words keeps them by holding the key.
   *
   * The language comes off `<html lang>`, which `app.component.ts:255` sets at boot; outside the
   * app (the form editor) there is none, so the source string renders, as it did before.
   */
  const t = (s) => {
    const fromApp = typeof window.t === 'function' ? window.t(s) : s
    if (fromApp !== s) return fromApp
    const el = window.document && window.document.documentElement
    const dictionary = (window.tangyDigestTranslations || {})[(el && el.lang) || '']
    return (dictionary && dictionary[s]) || fromApp
  }

  /**
   * LEGACY ONLY — the six ids that have their own `digest<Id>` prop.
   *
   * ⛔ This is no longer what the screen renders. The summary walks the row and `rollup.meta`, so a
   * pipeline input this list has never heard of shows up with its own caption. The list survives to
   * go on writing `digestUsage`…`digestEvals` for one release, so responses already saved and
   * anything reading them keep their shape. Do not add to it; add a label to the pipeline input.
   */
  const CATEGORIES = [
    { id: 'usage' }, { id: 'lessons' }, { id: 'activities' },
    { id: 'other' }, { id: 'reports' }, { id: 'evals' }
  ]

  const PERIOD_LABEL = { week: 'this week', month: 'this month', current: 'in total' }

  /**
   * The window each period covers, in the coach's words. `window.t` KEYS, not text.
   *
   * Only the periods a form offers in its picker need an entry; anything else shows no note rather
   * than a guess. `week4`'s note names MONDAY THREE WEEKS AGO, never "28 days": `rollup` builds the
   * window from four whole ISO week keys with this week included (`shared/integration/digest.js`
   * `rollingWeeks`), so it runs 22 days on a Monday and 28 on a Sunday.
   */
  const PERIOD_NOTE = {
    week: 'Monday to today',
    week4: 'From Monday 3 weeks ago to today',
    month: 'From the 1st of the month to today',
    current: 'Everything up to today'
  }

  /**
   * What to call one period.
   *
   * ⛔ A ROLLING WINDOW'S COUNT IS READ OFF THE KEY, NEVER ASSUMED. `rollup` builds these as
   * `'week' + n` and `'day' + n` from the pipeline's own `rollingWeeks`/`rollingDays`, so the number
   * in the key IS the number of weeks or days. A table entry hardcoding `week4` would mislabel a
   * pipeline configured with anything else — which is exactly why the summary line refused to name
   * `week4` at all until this rule existed.
   */
  function periodLabelKey (period) {
    const rolling = /^(week|day)(\d+)$/.exec(period)
    if (rolling) return 'the last ' + rolling[2] + (rolling[1] === 'week' ? ' weeks' : ' days')
    return PERIOD_LABEL[period] || period
  }

  /**
   * A histogram cell flattened to one total per band. PURE.
   *
   * `ageHistogram` emits `{ <band>: n }`, or `{ <by>: { <band>: n } }` when the definition gave it
   * a second key (`digest.js:1260`). That second key exists so a reader can FILTER what it already
   * holds -- it is a curriculum group id here, writer-controlled and unbounded, so one figure per
   * group is a screen nobody authored and a caption nobody can label. The figure a coach is shown
   * is the total, so the bands SUM across it.
   *
   * Two levels and no more: a `by` key nests exactly one. Anything deeper is not a histogram.
   */
  function bandTotals (cell) {
    const totals = {}
    const add = (band, n) => { if (typeof n === 'number') totals[band] = (totals[band] || 0) + n }
    for (const [key, value] of Object.entries(cell)) {
      if (typeof value === 'number') { add(key, value); continue }
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      for (const [band, n] of Object.entries(value)) add(band, n)
    }
    return totals
  }

  /** The form's redux store, or null before the form has mounted. */
  function formState () {
    const form = document.querySelector('tangy-form')
    return form && form.store ? form.store.getState() : null
  }

  /**
   * A named input's value out of the store.
   *
   * The store is the only source available here: the location lives in the `visit` item while this
   * element sits in `teaching`, and `tangy-form-item`'s live-DOM lookup only covers the current
   * item. `ITEM_SAVE` is dispatched on Next/Back/GoTo (`tangy-form.js:601/611/621`), so by the time
   * a later item opens the value is present.
   */
  function inputValue (state, name) {
    if (!state || !name) return undefined
    for (const item of state.items || []) {
      for (const input of item.inputs || []) {
        if (input && input.name === name) return input.value
      }
    }
    return undefined
  }

  /**
   * The location value, BY SHAPE — an array whose entries carry a `level`.
   *
   * `state.location` is NOT populated here: `tangy-form-reducer.js:322-329` fills it only for an
   * input literally named `location`, and the coach form's is named `teacher`.
   */
  function locationValue (state, preferredName) {
    if (preferredName) {
      const named = inputValue(state, preferredName)
      if (Array.isArray(named)) return named
    }
    for (const item of (state && state.items) || []) {
      for (const input of item.inputs || []) {
        const v = input && input.value
        if (Array.isArray(v) && v.length && v[0] && typeof v[0].level === 'string') return v
      }
    }
    return []
  }

  /** The entry for one level, or null. An unselected level is stored with `value: ''`. */
  function levelEntry (path, level) {
    const found = (path || []).find(e => e && e.level === level && e.value)
    return found || null
  }

  /**
   * Row keys that are the row's own bookkeeping, never a pipeline input.
   *
   * Everything else on a row IS an input, because `rollup` writes one key per input id and nothing
   * else. Walking the row blindly would publish `labels` and `teacherKey` as though they were
   * measurements.
   */
  const NOT_AN_INPUT = new Set(['teacherKey', 'label', 'labels', 'subgroups', 'teachers'])

  /** The deepest selected entry — the grain the coach actually chose. */
  function deepest (path) {
    for (let i = (path || []).length - 1; i >= 0; i--) {
      if (path[i] && path[i].value) return path[i]
    }
    return null
  }

  class TangyDigest extends HTMLElement {
    /**
     * Everything that reaches the response document, and therefore CSV and MySQL.
     *
     * `value` is the COACH'S answer. The `digest*` props are the evidence that was on screen when
     * they answered — kept so a reviewer can tell "coach said No while the app showed 40 sessions"
     * from "coach said No and the app showed nothing".
     */
    static get _props () {
      return [
        'name', 'value', 'label', 'period', 'periodLabel', 'locationInput', 'target', 'show',
        'hintText', 'overdue', 'overduePeriod', 'threshold',
        'digestFound', 'digestLevel', 'digestNode', 'digestTeacherKey', 'digestTeacherNo',
        'digestSuggested',
        // ⭐ EVERY figure the digest carried, keyed `inputId.measure`. One prop rather than one per
        // category, because `_props` is read as `this.constructor._props` — a CLASS static, the same
        // for every instance — so a per-form list is impossible by construction.
        //
        // It holds everything found, not only what `show` displayed: the point is to record what the
        // device knew when the coach answered, and a figure left off the screen is still evidence.
        'digestCounts',
        // Legacy, written alongside for one release so saved responses and any reader of them keep
        // working. New readers take `digestCounts`.
        'digestUsage', 'digestLessons', 'digestActivities', 'digestOther', 'digestReports',
        'digestEvals', 'digestStudents'
      ]
    }

    constructor () {
      super()
      this.value = ''
      this.digestFound = false
      this.digestSuggested = ''
      for (const key of ['digestLevel', 'digestNode', 'digestTeacherKey', 'digestTeacherNo']) this[key] = ''
      for (const key of ['digestUsage', 'digestLessons', 'digestActivities', 'digestOther',
        'digestReports', 'digestEvals', 'digestStudents']) this[key] = 0
      this.digestCounts = {}
      this._meta = { labels: {}, order: [] }
      this._options = []
      this._rendered = false
    }

    // ⛔ Each needs its setter: Back/Next hands the saved props back through tangy-form's
    // `setProps` = `Object.assign(this, props)`, and a getter-only prop throws there.
    get name () { return this.getAttribute('name') || '' }
    set name (value) { this.setAttribute('name', value) }
    get label () { return this.getAttribute('label') || '' }
    set label (value) { this.setAttribute('label', value) }
    get period () { return this.getAttribute('period') || 'week' }
    set period (value) { this.setAttribute('period', value) }
    get locationInput () { return this.getAttribute('location-input') || '' }
    set locationInput (value) { this.setAttribute('location-input', value) }
    get target () { return this.getAttribute('target') || '' }
    set target (value) { this.setAttribute('target', value) }
    get show () { return this.getAttribute('show') || '' }
    set show (value) { this.setAttribute('show', value) }
    get periodLabel () { return this.getAttribute('period-label') || '' }
    set periodLabel (value) { this.setAttribute('period-label', value) }
    // The picker's menu. Absent = no picker, which is every form authored before it existed.
    get periods () { return this.getAttribute('periods') || '' }
    set periods (value) { this.setAttribute('periods', value) }
    get hintText () { return this.getAttribute('hint-text') || '' }
    set hintText (value) { this.setAttribute('hint-text', value) }
    get overdue () { return this.getAttribute('overdue') || '' }
    set overdue (value) { this.setAttribute('overdue', value) }
    get overduePeriod () { return this.getAttribute('overdue-period') || '' }
    set overduePeriod (value) { this.setAttribute('overdue-period', value) }
    get threshold () { return this.getAttribute('threshold') || '' }
    set threshold (value) { this.setAttribute('threshold', value) }

    connectedCallback () {
      // Read the authored options BEFORE anything replaces the children. `<option value="1">` is the
      // stored authoring format for a Tangerine choice input, the same as `tangy-radio-buttons`.
      if (!this._options.length) {
        this._options = Array.from(this.querySelectorAll('option')).map(o => ({
          value: o.getAttribute('value'),
          label: (o.textContent || '').trim()
        }))
      }
      // No authored options = an info header with no buttons (owner, 2026-10-26). The value is
      // still stored: the threshold's answer, for CSV.
      this.render()
      this.load()
    }

    /** Resolve the location, fetch the digest, pre-select. Never throws into the form. */
    async load () {
      try {
        const path = locationValue(formState(), this.locationInput)
        const teacherNode = levelEntry(path, 'Teacher')
        const grain = levelEntry(path, 'School') || deepest(path)
        if (!grain) return this.render()

        this.digestLevel = grain.level
        this.digestNode = grain.value

        const doc = await this.fetchDigest(grain.level, grain.value)
        if (!doc) return this.render()

        this.apply(TangyDigest.pickTeacher(doc, teacherNode), (doc.rollup || {}).meta)
      } catch (error) {
        // A missing digest is an ordinary state on a device that has not synced one, not a fault.
        // Never let it block the form; the summary simply says it has no figures.
        console.warn('[tangy-digest]', error && error.message ? error.message : error)
      }
      this.render()
    }

    /** The digest document out of the device's own database. */
    async fetchDigest (level, nodeId) {
      const T = window.T
      if (!T || !T.user || typeof T.user.getUserDatabase !== 'function') return null
      const username = typeof T.user.getCurrentUser === 'function' ? await T.user.getCurrentUser() : null
      const db = await T.user.getUserDatabase(username)
      if (!db) return null
      try {
        return await db.get('digest:' + level + ':' + nodeId)
      } catch (error) {
        if (error && error.status === 404) return null
        throw error
      }
    }

    /**
     * The teacher's own row.
     *
     * Matched on the employment number carried in `labels.profile`, which is what the coach's own
     * `Teacher` node id is. Falls back to the whole-node figures when the coach selected no teacher,
     * so a school-level visit still shows something true rather than nothing.
     *
     * STATIC and pure, so it is specced without a DOM — `jsdom` cannot load under this repo's jest
     * (`testEnvironment: node`, and jsdom 29 pulls the ESM `@exodus/bytes`). This is the join, so it
     * does not go untested for want of a browser.
     */
    static pickTeacher (doc, teacherNode) {
      const rollup = (doc && doc.rollup) || {}
      const rows = Array.isArray(rollup.teachers) ? rollup.teachers : Object.values(rollup.teachers || {})
      if (teacherNode && teacherNode.value) {
        const wanted = String(teacherNode.value)
        const match = rows.find(r => r && r.labels && String(r.labels.profile) === wanted) ||
          rows.find(r => r && String(r.teacherKey) === wanted)
        if (match) return match
      }
      return rollup.node || null
    }

    /**
     * The figures for one row and period, plus the answer they imply. PURE.
     *
     * ⛔ `figures` IS READ FROM THE ROW, not from a list in this file. The pipeline decides what
     * inputs exist and what each aggregate is called; the row carries both. A hardcoded vocabulary
     * meant a new pipeline input produced a number that was in the document and invisible on screen
     * until this file was edited and the PWA re-released.
     *
     * `counts` and `students` are the LEGACY shape, kept so responses already saved keep theirs and
     * `digestUsage`…`digestStudents` go on being written. Read `figures` for anything new.
     *
     * ANY recorded activity counts as use, not sessions alone: a teacher who opened a lesson but
     * whose session rows never synced has still used the app. `threshold` sets how many make "used".
     */
    static readRow (row, period, overdue, threshold, overduePeriod) {
      const figures = {}
      let total = 0
      // ⛔ "COUNTED NONE" IS NOT "NOTHING TO COUNT". `total` cannot tell them apart — it is 0 for
      // both — and the difference is a screen telling a coach the teacher did not use the app.
      let hasPeriod = false
      for (const [inputId, cells] of Object.entries(row || {})) {
        if (NOT_AN_INPUT.has(inputId)) continue
        if (!cells || typeof cells !== 'object' || Array.isArray(cells)) continue
        const cell = cells[period]
        if (!cell || typeof cell !== 'object') continue
        hasPeriod = true
        for (const [as, value] of Object.entries(cell)) {
          // `n` and `seconds` are plain numbers; `days`, `students` and `avgPercentage` are objects
          // carrying `value` plus their own bookkeeping (`approx`, `sum`). Anything else is skipped
          // rather than rendered as `[object Object]`.
          const n = typeof value === 'number'
            ? value
            : (value && typeof value.value === 'number' ? value.value : null)
          if (n === null) {
            // ⭐ A HISTOGRAM CELL IS A MAP OF COUNTS, NOT ONE NUMBER, and before this it was
            // dropped on the floor: `age` carries no `value`, so "children flagged as stuck" was
            // in the delivered document and invisible on screen.
            //
            // ⛔ A `value` KEY MEANS A SINGLE MEASUREMENT, whatever its type. `latestBy` publishes
            // `{ at, value }`, and `value` is a curriculum group id -- walking it as a histogram
            // would put its `at`, a raw epoch instant, on screen as a figure.
            if (value && typeof value === 'object' && !Array.isArray(value) && !('value' in value)) {
              for (const [band, count] of Object.entries(bandTotals(value))) {
                figures[inputId + '.' + as + '.' + band] = count
              }
            }
            continue
          }
          figures[inputId + '.' + as] = n
          // ⛔ COUNTS ONLY. Summing `seconds` or an average would suggest "used" for a teacher whose
          // every count is zero.
          if (as === 'n') total += n
        }
      }

      // An input's latest instant (`<input>.since`) and its age histogram are read from the `current` period for every window.
      for (const [inputId, cells] of Object.entries(row || {})) {
        if (NOT_AN_INPUT.has(inputId) || !cells || typeof cells !== 'object') continue
        const since = cells.current && cells.current.since
        if (since && typeof since.value === 'number') figures[inputId + '.since'] = since.value
        if (period === 'current' || !cells.current || typeof cells.current !== 'object') continue
        for (const [as, value] of Object.entries(cells.current)) {
          if (!value || typeof value !== 'object' || Array.isArray(value) || 'value' in value) continue
          if (cells[period] && as in cells[period]) continue
          for (const [band, count] of Object.entries(bandTotals(value))) {
            figures[inputId + '.' + as + '.' + band] = count
          }
        }
      }

      // ⭐ "Not evaluated" — students seen EVER but not in this period. DERIVED HERE, not stored,
      // because it is a question about now: a count computed when the pipeline ran is already stale
      // on a device that has not synced, and nothing on screen would say so. `current` minus the
      // period is true whenever it is read, and needs no pipeline change — both numbers are in
      // every digest already delivered.
      //
      // ⛔ IT IS NOT THE TEACH RULE AND MUST NOT BE LABELLED AS IF IT WERE. `flags.js:208` counts a
      // student who was NEVER assessed as due; they have no log rows, the pipeline never sees them,
      // so this figure cannot include them. It is a FLOOR.
      //
      // ⭐ `overdue-period` gives it its OWN window. `day14` (the pipeline's `rollingDays: [14]`) is
      // Teach's own 14-day due rule, so for every child assessed at least once the coach reads the
      // teacher's number. Without it the figure falls back to `period`, as before.
      const window = overduePeriod || period
      if (overdue && window !== 'current') {
        const dot = overdue.indexOf('.')
        const inputId = dot === -1 ? overdue : overdue.slice(0, dot)
        const as = dot === -1 ? 'n' : overdue.slice(dot + 1)
        const cells = row && row[inputId]
        // ⛔ SUBTRACTING TWO APPROXIMATIONS IS NOT AN APPROXIMATION OF THE DIFFERENCE. Two upper
        // bounds can err in opposite directions, so the result bounds nothing. `distinctCount` goes
        // `approx` the moment it merges across teachers — the node row, shown when no teacher is
        // selected. Exact on both sides or no figure at all.
        const exact = (cell) => {
          const value = cell ? cell[as] : undefined
          if (typeof value === 'number') return value
          if (value && typeof value.value === 'number' && value.approx !== true) return value.value
          return null
        }
        const baseline = exact(cells && cells.current)
        const recent = exact(cells && cells[window])
        // Never negative: impossible from one pipeline, but a merged or partly-compacted row can
        // produce it, and a negative count of children is nonsense on a coach's screen.
        if (baseline !== null && recent !== null) {
          figures[overdue + '.overdue'] = Math.max(0, baseline - recent)
        }
      }

      const counts = {}
      for (const category of CATEGORIES) {
        const legacy = figures[category.id + '.n']
        counts[category.id] = typeof legacy === 'number' ? legacy : 0
      }
      return {
        figures,
        counts,
        hasPeriod,
        students: typeof figures['evals.students'] === 'number' ? figures['evals.students'] : 0,
        teacherKey: (row && row.teacherKey) || '',
        teacherNo: (row && row.labels && row.labels.profile) || '',
        // '' is the absence of an answer, not an answer. A period the row does not carry gets no
        // suggestion at all; a period it DOES carry with every count at zero still suggests No,
        // because that is a real measurement — the teacher had the app and did not open it.
        suggested: !hasPeriod ? '' : (total >= Math.max(1, parseInt(threshold, 10) || 1) ? '1' : '0')
      }
    }

    /**
     * Which figures to put on screen, in order. PURE.
     *
     * `show` is a comma list of `inputId` (meaning its count) or `inputId.measure`. Empty shows
     * everything the digest carries, ordered by the pipeline's own input order so the screen never
     * has to invent one. A key the digest does not carry is dropped, not rendered empty — a form
     * authored against a pipeline that has since lost an input must still render.
     */
    static visibleKeys (figures, show, meta) {
      const have = Object.keys(figures || {})
      const wanted = String(show || '').split(',').map(s => s.trim()).filter(Boolean)
      if (wanted.length) {
        const chosen = []
        for (const key of wanted.map(k => (k.indexOf('.') === -1 ? k + '.n' : k))) {
          // ⛔ A DERIVED FIGURE HAS NO NAME AN AUTHOR CAN KNOW TO TICK. `overdue="evals.students"`
          // publishes `evals.students.overdue`, and an exact-match list would filter the figure the
          // form just asked for straight back off the screen -- measured against both live forms
          // 2026-10-22, each carrying `show="evals.students,…"`. A ticked key brings its own derived
          // figure, next to the number it is derived from, which is where the two read together.
          for (const candidate of [key, key + '.overdue']) {
            if (have.includes(candidate) && !chosen.includes(candidate)) chosen.push(candidate)
          }
        }
        return chosen
      }
      const order = (meta && meta.order) || []
      const byInput = key => key.slice(0, key.indexOf('.'))
      const ranked = []
      for (const inputId of order) ranked.push(...have.filter(key => byInput(key) === inputId))
      for (const key of have) if (!ranked.includes(key)) ranked.push(key)
      return ranked
    }

    /**
     * One figure as shown on the card. PURE. An `<input>.since` instant is a date, "16 December, 2026",
     * with the month in `locale`; every other figure is a number.
     * @param {string} key the figure key
     * @param {number} n the figure
     * @param {string} [locale] from `T.dateLocale()`; undefined is the tablet locale
     * @returns {string} the text to show
     */
    static figureText (key, n, locale) {
      if (key.slice(-6) !== '.since') return formatFigure(n)
      const day = new Date(n)
      const month = day.toLocaleDateString(locale, { month: 'long' })
      return day.getDate() + ' ' + month + ', ' + day.getFullYear()
    }

    /**
     * What to call one figure. PURE.
     *
     * The definition's label first — it travels with the digest in `rollup.meta`, so adding an input
     * names it everywhere without touching this file. Then the app's translations. Then the id
     * itself, spaced out: readable, and obviously unnamed, which is the cue to add a label.
     */
    static captionFor (key, meta) {
      const labels = (meta && meta.labels) || {}
      if (labels[key]) return t(labels[key])
      // ⭐ THE ONE FIGURE THIS FILE NAMES, and the exception is deliberate: every other caption
      // travels with the digest in `meta.labels`, but this one is derived here (see `readRow`), so
      // no definition exists to carry it. The words are QUOTED FROM TEACH — `flags.js:231`,
      // `STUDENT_STATUS.pending.label` — so the coach reads the same phrase the teacher is shown,
      // and in Swahili resolves to the same `translation.sw.json` entry, "Anahitaji kupimwa".
      // A form or pipeline can still override it by naming the key in `meta.labels` above.
      if (key.slice(-8) === '.overdue') return t('Due for testing')
      const dot = key.indexOf('.')
      const inputId = dot === -1 ? key : key.slice(0, dot)
      const measure = dot === -1 ? 'n' : key.slice(dot + 1)
      if ((measure === 'n' || measure === 'since') && labels[inputId]) return t(labels[inputId])
      if (t(key) !== key) return t(key)
      return measure === 'n' ? inputId : inputId + ' ' + measure
    }

    /**
     * The `periods` attribute, parsed into the picker's options. PURE.
     *
     * `periods="week,week4,month,current"` — or `week|Wiki hii` to author the label in the form's
     * own language, which is what a group shipping one `form.html` per language wants.
     *
     * ⛔ RETURNS KEYS, NOT TEXT. `window.t` is `r => window.translation[r] || r`, so an unkeyed
     * label renders English rather than blank — and resolving it here would need `window`, the one
     * thing that makes a function untestable in this spec's harness.
     *
     * An absent or empty attribute yields no options, so every form authored before this renders
     * exactly as it did.
     */
    static periodOptions (attr) {
      return String(attr || '').split(',').map(entry => entry.trim()).filter(Boolean).map(entry => {
        const bar = entry.indexOf('|')
        const value = (bar === -1 ? entry : entry.slice(0, bar)).trim()
        const authored = bar === -1 ? '' : entry.slice(bar + 1).trim()
        return { value, labelKey: authored || periodLabelKey(value), noteKey: PERIOD_NOTE[value] || '' }
      })
    }

    static levelEntry (path, level) { return levelEntry(path, level) }
    static locationFrom (state, preferredName) { return locationValue(state, preferredName) }

    /**
     * Copy the figures onto the serialised props and derive the suggested answer.
     *
     * ⛔ `digestFound` MEANS "FIGURES WERE ON SCREEN", not "a row was matched". A row matched for a
     * period the digest does not carry has nothing to show, and saying it was found would put an
     * empty grid in front of the coach instead of the line telling them why it is empty.
     */
    apply (row, meta) {
      if (!row) return
      // ⛔ A COMPLETED RESPONSE SHOWS WHAT WAS ON SCREEN THEN, never today's digest (owner,
      // 2026-10-26). tangy-form restores the saved props before the fetch resolves, so on a complete
      // form or a locked (read-only) item the snapshot stands. A draft (`complete: false`) always
      // reads, so a teacher who syncs after the coach asks shows up on the coach's screen.
      // Captions are vocabulary, not evidence, so they come from the digest even when frozen.
      this._meta = meta && typeof meta === 'object' ? meta : { labels: {}, order: [] }
      if (this.frozen()) return
      // ⛔ KEPT SO THE PICKER NEEDS NO SECOND FETCH. The row carries every period the pipeline
      // publishes; switching window is a re-read of what is already in hand. Set AFTER the frozen
      // return above, deliberately: with no row there is no picker, which is what a completed
      // response wants — a snapshot cannot be re-cut.
      this._row = row
      const read = TangyDigest.readRow(row, this.period, this.overdue, this.threshold, this.overduePeriod)
      this.digestCounts = read.figures
      this.digestFound = read.hasPeriod
      this.digestTeacherKey = read.teacherKey
      this.digestTeacherNo = read.teacherNo
      for (const category of CATEGORIES) this[propFor(category.id)] = read.counts[category.id]
      this.digestStudents = read.students
      this.digestSuggested = read.suggested

      // Only ever a SUGGESTION. A value the coach already chose is never overwritten — including on
      // resume, where the form rehydrates `.value` before this resolves.
      //
      // ⛔ And only ever from a figure actually read. With no suggestion there is nothing to select,
      // so the coach answers from what they just watched in the classroom — which on this question
      // is the better source than a file the device has not caught up with.
      // With no authored options there is no coach's answer to protect: the value IS the digest's.
      const unanswered = this.value === '' || this.value === null || this.value === undefined
      if (this.digestSuggested && (unanswered || !this._options.length)) {
        this.select(this.digestSuggested, { silent: false })
      }
    }

    /** Set the answer, mirror it to `target` when configured, and tell the form. */
    select (value, { silent } = {}) {
      this.value = value
      if (this.target) this.writeTarget(value)
      this.renderChoices()
      if (!silent) this.dispatchEvent(new Event('change'))
    }

    /**
     * The answer in the shape the destination input actually holds.
     *
     * ⛔ A TANGY-FORM INPUT'S `value` IS NOT ALWAYS A STRING, and writing the wrong shape is not a
     * cosmetic miss — every one of these declares `observer: 'reflect'` on `value`, so the write is
     * also what paints the control. Read from `client/node_modules/tangy-form` 2026-10-21:
     *
     *   tangy-radio-buttons, tangy-checkboxes   `type: Array`, one `{name, label, value}` state per
     *                                           authored option, keyed by the option's value
     *                                           (`tangy-radio-buttons.js:260-265`). `reflect()`
     *                                           runs `this.value.find(...)` on it — a string there
     *                                           is a TypeError INSIDE A POLYMER OBSERVER, the
     *                                           failure CLAUDE.md records as correct structure with
     *                                           every binding blank and nothing in the console.
     *   tangy-checkbox, tangy-toggle            `'on'` or `''` and nothing else. Written raw, the
     *                                           answer `'0'` is a TRUTHY STRING and ticks the box
     *                                           for "No, not used" (`tangy-checkbox.js:147-152`).
     *   tangy-input, tangy-select, textarea     the scalar, unchanged.
     *
     * A new array, never a mutated one: Polymer dirty-checks by reference, so editing the states in
     * place leaves the document right and the wrong button lit.
     */
    static shapeFor (el, value) {
      if (Array.isArray(el.value)) {
        return el.value.map(state => ({
          ...state,
          value: state && state.name === String(value) ? 'on' : ''
        }))
      }
      // ponytail: a two-tag list, because only these two inputs carry the on/off vocabulary. An
      // option value outside it cannot be said with a checkbox at all, so anything else reads off.
      if (['TANGY-CHECKBOX', 'TANGY-TOGGLE'].includes(String(el.tagName || '').toUpperCase())) {
        return ['1', 'on', 'true'].includes(String(value)) ? 'on' : ''
      }
      return value
    }

    /**
     * Feed the answer to another input by name.
     *
     * Only an input in the CURRENT item can be written this way — a different item exists in the
     * store but not in the DOM. That is the same boundary `tangy-form-item`'s own helpers observe.
     */
    writeTarget (value) {
      const item = this.closest('tangy-form-item')
      // ⛔ A NAME IS NOT A SELECTOR. The editor's name field takes any text, and concatenating one
      // into `[name="…"]` makes a quote a PARSE ERROR: `querySelector` throws rather than missing,
      // and the throw leaves `select()` half-done — the value is set, but nothing repaints and the
      // form is never told, so the coach's tap does nothing at all. Matching on the attribute
      // removes the selector and the whole class with it.
      const el = item && Array.from(item.querySelectorAll('[name]'))
        .find(candidate => candidate.getAttribute
          ? candidate.getAttribute('name') === this.target
          : candidate.name === this.target)
      if (!el) return
      el.value = TangyDigest.shapeFor(el, value)
      el.dispatchEvent(new Event('change'))
    }

    /**
     * ⛔ RENDERS INTO THE SHADOW ROOT, AND THAT IS NOT COSMETIC.
     *
     * The form editor serialises an element's LIGHT DOM back into `form.html`. Measured on the rig
     * 2026-10-21: while this rendered into the light DOM, opening `observation-sw` in the editor and
     * saving wrote `<div class="tdu">…</div>` into the form definition and DESTROYED the authored
     * `<option>` children, leaving the English empty-state sentence inside a Swahili form. Every
     * other tangy-form input renders into a shadow root for exactly this reason.
     *
     * The light DOM stays the authoring surface — `<option>` children, read once in
     * `connectedCallback` before anything renders — and nothing ever writes to it.
     */
    render () {
      if (!this._rendered) {
        const root = this.attachShadow({ mode: 'open' })
        root.innerHTML =
          // Label, then hint, then the input — the order `tangy-input` uses (`tangy-input.js:197`),
          // so this element reads like every other question on the form rather than parking its
          // hint at the bottom.
          '<div class="tdu"><div class="tdu-label"></div><div class="tdu-hint"></div>' +
          // `aria-live` because switching the period REPAINTS THIS BOX IN PLACE -- no navigation and
          // no focus move, so a screen reader has nothing else to notice. `polite` waits for a gap
          // rather than cutting the coach off mid-sentence; the box is rebuilt whole, so the whole
          // of it is announced.
          '<div class="tdu-summary" aria-live="polite"></div><div class="tdu-choices"></div></div>'
        this._rendered = true
        this.appendStyle()
      }
      const labelEl = this.shadowRoot.querySelector('.tdu-label')
      if (labelEl) labelEl.textContent = t(this.label)
      const hintEl = this.shadowRoot.querySelector('.tdu-hint')
      // `textContent`, so authored form text is never parsed, and verbatim, so the Swahili form
      // carries its own sentence without a translation key having to exist for it.
      if (hintEl) hintEl.textContent = this.hintText
      this.renderSummary()
      this.renderChoices()
    }

    /**
     * ⛔ BUILT WITH DOM METHODS, NOT innerHTML, and two of these values are why.
     *
     * `digestTeacherNo` is `teacher_no` off a roster-imported `user-profile` — operator-supplied
     * text that has crossed two groups to get here. The option labels and values come from the form
     * definition. Neither is ours to trust, and `textContent` makes the question moot rather than
     * relying on the data staying well behaved.
     */
    renderSummary () {
      const box = this.shadowRoot && this.shadowRoot.querySelector('.tdu-summary')
      if (!box) return
      box.textContent = ''
      // ⛔ The hint goes on LAST but matters MOST in the empty branch — it is the sentence that tells
      // the coach the figures come from the teacher's last sync, so it is appended on both paths.
      const options = TangyDigest.periodOptions(this.periods)
      const empty = el('div', 'tdu-empty', t('No usage figures have reached this device yet.'))
      // A matched row with an empty window still shows the menu: it is the only way back to a
      // window that has figures.
      if (!this.digestFound && !(options.length && this._row)) {
        box.appendChild(empty)
        return
      }
      const who = this.digestTeacherNo
        ? t('Teacher') + ' ' + this.digestTeacherNo
        : t('This school')
      // The picker takes over the period's own words when a form offers one, because that is where
      // the coach already reads which window they are looking at. No picker, no change: the
      // authored label first, otherwise `periodLabelKey`, which reads a rolling window's count off
      // its own key rather than assuming the pipeline's `rollingWeeks`.
      const line = el('div', 'tdu-who')
      if (options.length && this._row) {
        line.appendChild(el('span', 'tdu-whotext', who + ' — '))
        line.appendChild(this.buildPeriodSelect(options))
        box.appendChild(line)
        const chosen = options.find(option => option.value === this.period)
        if (chosen && chosen.noteKey) box.appendChild(el('div', 'tdu-note', t(chosen.noteKey)))
      } else {
        line.textContent = who + ' — ' + (this.periodLabel || t(periodLabelKey(this.period)))
        box.appendChild(line)
      }
      if (!this.digestFound) {
        box.appendChild(empty)
        return
      }

      const grid = el('div', 'tdu-grid')
      for (const key of TangyDigest.visibleKeys(this.digestCounts, this.show, this._meta)) {
        const n = this.digestCounts[key]
        if (typeof n !== 'number') continue
        const cell = el('div', 'tdu-cell')
        cell.appendChild(el('div', 'tdu-n', TangyDigest.figureText(key, n, window.T && window.T.dateLocale ? window.T.dateLocale() : undefined)))
        cell.appendChild(el('div', 'tdu-cap', TangyDigest.captionFor(key, this._meta)))
        grid.appendChild(cell)
      }
      box.appendChild(grid)
    }

    /**
     * The period menu, built with DOM methods for the same reason the summary is: an option's label
     * may be authored per form, and `textContent` makes trusting it moot.
     */
    buildPeriodSelect (options) {
      const select = document.createElement('select')
      select.className = 'tdu-period'
      // The question's own label is already on screen above; this names the control itself, which is
      // what a screen reader reaches for when it lands on the select rather than the question.
      select.setAttribute('aria-label', t('Period shown'))
      for (const option of options) {
        const node = document.createElement('option')
        node.value = option.value
        node.textContent = t(option.labelKey)
        if (option.value === this.period) node.selected = true
        select.appendChild(node)
      }
      select.onchange = () => this.switchPeriod(select.value)
      return select
    }

    /**
     * Show another window of the SAME row. No fetch, no pipeline change.
     *
     * ⛔ `period` is in `_props`, so the window the coach was actually looking at is saved with the
     * answer rather than being guessed at from the form definition later.
     */
    /**
     * A response that can no longer be re-read: complete, or in a read-only item.
     *
     * One test, two callers, because the two disagreeing is the bug -- `switchPeriod` set the
     * window and re-marked from a stale suggestion while `apply()` bailed on its first line.
     */
    frozen () {
      const item = this.closest && this.closest('tangy-form-item')
      const state = formState()
      return !!((state && state.form && state.form.complete) || (item && item.locked))
    }

    switchPeriod (value) {
      // ⛔ A SAVED RESPONSE CANNOT BE RE-CUT (owner, 2026-11-25): "it contains the data it was
      // saved with when selected". Without this the window moved, `apply()` refused to re-read,
      // and the re-mark below overwrote the coach's answer from the PREVIOUS window's suggestion.
      if (this.frozen()) return
      this.period = value
      this.apply(this._row, this._meta)
      // THE MARK FOLLOWS THE WINDOW ON SCREEN. `apply()` refuses to overwrite an answer that is
      // already there, which is right where it is called from -- on load, and on resume, where
      // tangy-form rehydrates `.value` before the fetch resolves -- and wrong here: a switch is the
      // coach deliberately asking for a different window, and a record whose `period` says `week4`
      // while its answer was derived from `week` misreports what they were looking at.
      //
      // Only when the window actually produced a mark. `digestSuggested` is '' for a period the row
      // does not carry (`readRow`), and an empty window is no rule to re-apply, so the answer
      // stands rather than being blanked by a window with nothing in it.
      if (this.digestSuggested && String(this.value) !== String(this.digestSuggested)) {
        this.select(this.digestSuggested, { silent: false })
      }
      this.renderSummary()
    }

    renderChoices () {
      const box = this.shadowRoot && this.shadowRoot.querySelector('.tdu-choices')
      if (!box) return
      box.textContent = ''
      for (const option of this._options) {
        const button = el('button', 'tdu-opt', t(option.label))
        button.type = 'button'
        if (String(this.value) === String(option.value)) button.classList.add('tdu-on')
        button.onclick = () => this.select(option.value)
        box.appendChild(button)
      }
    }

    /**
     * Styles, once per SHADOW ROOT rather than once per page.
     *
     * A document stylesheet does not cross a shadow boundary, so these have to live inside the root
     * they style. That also means the class names are scoped to this element and cannot collide with
     * a form's own CSS, which the page-level `#tdu-style` could.
     *
     * Orange-led per the brand guide: Deep Orange `#F26F10` is the selected state. Body copy stays
     * Dark Gray `#6D6E71` — the oranges are reserved for fills and large figures because they do not
     * carry AA contrast on white at body size.
     */
    appendStyle () {
      const style = document.createElement('style')
      style.textContent = [
        '.tdu{font-family:Roboto,"Helvetica Neue",Helvetica,Arial,sans-serif;color:#6D6E71;margin:8px 0 16px}',
        '.tdu-label{color:#000;font-size:1rem;margin-bottom:8px}',
        '.tdu-summary{background:#FFF7F0;border-left:4px solid #F26F10;border-radius:4px;padding:12px;margin-bottom:12px}',
        '.tdu-who{font-size:.8rem;text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px;',
        'display:flex;align-items:center;flex-wrap:wrap;gap:8px}',
        // 44px, the same target as `.tdu-opt` below — this is a tablet, and a control a coach has
        // to aim at is a control they stop using. Deep Orange marks it as the one thing on the
        // summary card that is theirs to change; `#CC5500` carries AA on `#FFF7F0` where the
        // lighter oranges do not.
        '.tdu-period{font:inherit;font-size:.85rem;text-transform:none;letter-spacing:normal;',
        'padding:9px 10px;min-height:44px;box-sizing:border-box;border:1px solid #F26F10;',
        'background:#fff;color:#CC5500;border-radius:4px;cursor:pointer}',
        '.tdu-note{font-size:.75rem;font-style:italic;margin:-2px 0 8px}',
        '.tdu-note:empty{display:none}',
        '.tdu-grid{display:flex;flex-wrap:wrap;gap:16px}',
        '.tdu-cell{min-width:72px}',
        '.tdu-n{font-size:1.5rem;line-height:1.1;color:#CC5500}',
        '.tdu-cap{font-size:.75rem}',
        // Matches the weight and spacing `tangy-input` gives its own `.hint-text`, so a coach reads
        // one kind of hint on this form, not two.
        '.tdu-hint{font-size:.85rem;margin:0 0 10px}',
        '.tdu-hint:empty{display:none}',
        '.tdu-empty{font-size:.85rem;font-style:italic}',
        '.tdu-choices{display:flex;flex-wrap:wrap;gap:8px}',
        '.tdu-opt{font:inherit;font-size:.95rem;padding:10px 16px;border:1px solid #A7A9AC;',
        'background:#fff;color:#6D6E71;border-radius:4px;cursor:pointer;min-height:44px}',
        '.tdu-opt.tdu-on{background:#F26F10;border-color:#F26F10;color:#fff}',
        '@media (max-width:420px){.tdu-opt{flex:1 1 100%}}'
      ].join('')
      this.shadowRoot.appendChild(style)
    }
  }

  /**
   * One figure as a coach should read it: at most two decimal places.
   *
   * ⛔ DISPLAY ONLY. `digestCounts` keeps the full number, because the stored evidence is what a
   * reviewer checks against the digest and rounding it would make the two disagree. An `avg`
   * aggregate divides a sum by a count, so `94.15384615384616` is the ordinary case, not an odd one.
   *
   * Trailing zeros are dropped — 94.5 reads better than 94.50 under a caption two lines long.
   */
  function formatFigure (n) {
    return String(Math.round(n * 100) / 100)
  }

  /** `usage` → `digestUsage`. One naming rule rather than a second lookup table to keep in step. */
  function propFor (inputId) {
    return 'digest' + inputId.charAt(0).toUpperCase() + inputId.slice(1)
  }

  /** An element with a class and text. `textContent`, so nothing interpolated is ever parsed. */
  function el (tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  window.customElements.define(TAG, TangyDigest)

  // No editor widget is registered yet.
  //
  // A widget whose name EQUALS its `claimElement` is destructive: the editor's `wrap()` makes the
  // widget element the PARENT of what it claims, so this element would be nested inside itself, and
  // the widget's own `render()` (it overwrites the host's innerHTML) would then delete the element
  // together with its <option> children on the first save. tangy-form-editor's `define()` now
  // refuses that registration outright rather than leaving it to be discovered at render.
  //
  // ⛔ CORRECTION, measured on the rig 2026-10-21. This comment used to claim that an element no
  // widget claims "is wrapped in `tangy-box` and survives an editor round trip intact". IT DOES
  // NOT. Opening `observation-sw` in the editor and saving wrote this element's RENDERED markup
  // into `form.html` and destroyed its <option> children, because the editor serialises an
  // element's light DOM and this one rendered there. Rendering into a shadow root is what makes the
  // round trip safe -- see `render()`. The claim was never measured before it was written down.
  //
  // The palette half is now real: `window.tangyFormEditorWidgets.define()` takes `{label, icon}`
  // and the "Insert here" panel appends any labelled widget under Specialty, so a widget shipped
  // beside this file would appear in this group only. Until one exists, hand-edit the form.
})()
