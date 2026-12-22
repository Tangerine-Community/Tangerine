/**
 * Specs for `client/tangy-digest.js`. No jsdom (jest env is node; jsdom pulls ESM), so the element
 * loads against a stub global and only its pure statics are specced; rendering is not covered.
 */

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SOURCE = fs.readFileSync(path.join(__dirname, 'client', 'tangy-digest.js'), 'utf8')

/**
 * Load the element against the smallest global that lets it define itself.
 *
 * Only `customElements` is touched at load; `document` is reached from render methods alone, which
 * this spec does not call.
 */
function loadElement (opts = {}) {
  let defined = null
  const context = {
    console,
    // The host app's own translator and the language it put on <html>. Absent by default, which is
    // the state every other test in this file runs in.
    t: opts.translate,
    tangyDigestTranslations: opts.translations,
    // Browser globals the file closes over at definition time; HTMLElement must exist before `extends`.
    HTMLElement: class {
      getAttribute (name) { return this._attrs && name in this._attrs ? this._attrs[name] : null }
      setAttribute (name, value) { (this._attrs = this._attrs || {})[name] = String(value) }
      // `select()` ends in one, so anything that reaches the answer reaches this. Recorded rather
      // than ignored: a test that asserts the mark moved should be able to assert the form was told.
      dispatchEvent (event) { (this._events = this._events || []).push(event && event.type) }
    },
    Event: class { constructor (type) { this.type = type } },
    document: {
      // `app.component.ts:255` sets this to the group's language code at boot, which is the only
      // place the element can read the current language from.
      documentElement: { lang: opts.lang || '' },
      getElementById: () => null,
      createElement: () => ({ style: {}, classList: { add () {} }, appendChild () {} }),
      head: { appendChild () {} },
      // `formState()` reaches the form's redux store through this one lookup. Absent by default,
      // which is the state every other test in this file runs in; a test that needs the frozen
      // path hands in a form whose store it controls.
      querySelector: (selector) => (selector === 'tangy-form' ? (opts.form || null) : null)
    }
  }
  context.window = context
  context.window.customElements = {
    get: () => undefined,
    define: (tag, klass) => { defined = klass }
  }
  vm.createContext(context)
  vm.runInContext(SOURCE, context)
  if (!defined) throw new Error('the element never registered')
  return defined
}

const TangyDigest = loadElement()

/** A digest teacher row as the pipeline writes it. */
const row = (teacherNo, counts = {}, students) => {
  const out = { teacherKey: 'guid-' + teacherNo, labels: { profile: teacherNo, usage: 'a.username' } }
  for (const [id, n] of Object.entries(counts)) out[id] = { week: { n } }
  if (students !== undefined) {
    out.evals = out.evals || { week: { n: counts.evals || 0 } }
    out.evals.week.students = { value: students }
  }
  return out
}

const doc = (rows, node = {}) => ({ _id: 'digest:School:S1', level: 'School', rollup: { teachers: rows, node } })

/** A `tangy-location` value: full depth, unselected levels carry `value: ''`. */
const locationPath = (school, teacher) => [
  { level: 'Region', value: 'TZ54', label: '' },
  { level: 'District', value: 'D1', label: '' },
  { level: 'Shehia', value: 'SH1', label: '' },
  { level: 'School', value: school, label: '' },
  { level: 'Teacher', value: teacher === undefined ? '' : teacher, label: '' }
]

const stateWith = (value, name = 'teacher') => ({
  items: [{ name: 'visit', inputs: [{ name, value }] }]
})

describe('tangy-digest — the serialisation contract', () => {

  // - `_props` IS the contract with CSV and MySQL: `html-element-props.js:16` serialises exactly
  // this list into the response document. A name dropped from here vanishes from the export silently.
  it('carries the answer and the evidence that was on screen', () => {
    expect(TangyDigest._props).toEqual(expect.arrayContaining([
      'name', 'value', 'period', 'show',
      'digestTeacherKey', 'digestTeacherNo', 'digestSuggested',
      // The whole figure map. Dropping this drops every figure from a pipeline input the legacy
      // list below has never heard of -- silently, which is why it is asserted by name.
      'digestCounts',
      'digestUsage', 'digestLessons', 'digestActivities', 'digestOther',
      'digestReports', 'digestEvals', 'digestStudents'
    ]))
  })

  // - Back/Next runs `tangy-form-item.reflect()`, which hands every saved prop back through
  // `setProps` = `Object.assign(this, props)`. A prop with a getter and no setter throws there,
  // and the coach cannot leave the page.
  it('takes every one of its props back, as tangy-form does on Back and Next', () => {
    const el = new TangyDigest()
    const saved = { name: 'app_usage', label: 'Using it?', period: 'month', locationInput: 'teacher',
      target: 'other', value: '1' }
    TangyDigest._props.forEach(prop => { if (!(prop in saved)) saved[prop] = el[prop] })
    expect(() => Object.assign(el, saved)).not.toThrow()
    expect([el.name, el.label, el.period, el.locationInput, el.target, el.value])
      .toEqual(['app_usage', 'Using it?', 'month', 'teacher', 'other', '1'])
  })
})

describe('tangy-digest — the teacher match', () => {

  // THE JOIN. The coach's Teacher node id is an employment number; the digest row carries it in
  // `labels.profile`. Everything in this feature rests on this one match.
  it('matches on the employment number from the location list', () => {
    const picked = TangyDigest.pickTeacher(
      doc([row('990001', { usage: 3 }), row('990002', { usage: 41 })]),
      { level: 'Teacher', value: '990002' }
    )
    expect(picked.teacherKey).toBe('guid-990002')
  })

  // REFUSE as well as admit: a wrong number must not quietly return someone else's figures.
  it('does not fall through to another teacher when the number is unknown', () => {
    const picked = TangyDigest.pickTeacher(
      doc([row('990001', { usage: 3 })], { usage: { week: { n: 60 } } }),
      { level: 'Teacher', value: '777777' }
    )
    expect(picked.teacherKey).toBeUndefined()
    expect(picked.usage.week.n).toBe(60)
  })

  it('falls back to the whole-node figures when no teacher was selected', () => {
    const picked = TangyDigest.pickTeacher(
      doc([row('990002', { usage: 41 })], { usage: { week: { n: 60 } } }),
      { level: 'Teacher', value: '' }
    )
    expect(picked.usage.week.n).toBe(60)
  })

  it('also matches on the profile GUID, for a list keyed that way', () => {
    const picked = TangyDigest.pickTeacher(
      doc([row('990002', { usage: 41 })]),
      { level: 'Teacher', value: 'guid-990002' }
    )
    expect(picked.labels.profile).toBe('990002')
  })
})

describe('tangy-digest — the figures and the suggestion', () => {

  it('reads every category for the configured period', () => {
    const read = TangyDigest.readRow(
      row('990002', { usage: 41, lessons: 2, activities: 3, other: 1, reports: 5, evals: 7 }, 19),
      'week'
    )
    expect(read.counts).toMatchObject({
      usage: 41, lessons: 2, activities: 3, other: 1, reports: 5, evals: 7
    })
    expect(read.students).toBe(19)
    expect(read.teacherNo).toBe('990002')
  })

  it('reports zero for a category the pipeline does not define, rather than NaN', () => {
    const read = TangyDigest.readRow(row('990002', { usage: 4 }), 'week')
    expect(read.counts.lessons).toBe(0)
    expect(read.counts.reports).toBe(0)
  })

  it('reads the period it is asked for, not a fixed one', () => {
    const teacher = { teacherKey: 'k', labels: {}, usage: { week: { n: 0 }, month: { n: 12 } } }
    expect(TangyDigest.readRow(teacher, 'week').counts.usage).toBe(0)
    expect(TangyDigest.readRow(teacher, 'month').counts.usage).toBe(12)
  })

  // ADMIT and REFUSE both. A suggestion that is always '1' passes any test that only checks '1'.
  it('suggests Yes on any recorded activity and No on none', () => {
    expect(TangyDigest.readRow(row('a', { usage: 1 }), 'week').suggested).toBe('1')
    // - The refusal case carries the period with a zero in it. It used to pass `{}` -- a row with
    // no inputs whatsoever -- which is not "counted none", it is "nothing to count", and asserting
    // '0' there is what encoded the defect below.
    expect(TangyDigest.readRow(row('a', { usage: 0 }), 'week').suggested).toBe('0')
  })

  // A teacher whose sessions never synced but who opened a lesson HAS used the app. Keying the
  // suggestion on sessions alone would tell the coach the opposite.
  it('counts a lesson as use even with no sessions at all', () => {
    expect(TangyDigest.readRow(row('a', { usage: 0, lessons: 1 }), 'week').suggested).toBe('1')
    expect(TangyDigest.readRow(row('a', { usage: 0, reports: 1 }), 'week').suggested).toBe('1')
  })

  // "Counted none" and "nothing to look in" are different answers: a missing period must not
  // render as "teacher did not use the app" (stale digest, or a period the pipeline does not publish).
  it('reports a period the row does not carry as UNKNOWN, not as zero', () => {
    const read = TangyDigest.readRow(row('a', { usage: 5 }), 'week4')
    expect(read.hasPeriod).toBe(false)
    // '' and not '0'. '0' is an answer; this is the absence of one.
    expect(read.suggested).toBe('')
  })

  // The ADMIT case for the same control, and the reason it is not simply "never suggest No": a
  // period that IS carried and counts nothing is a real measurement -- the teacher had the app and
  // did not open it -- so it must still suggest No.
  it('still suggests No when the period IS carried and every count is zero', () => {
    const read = TangyDigest.readRow(row('a', { usage: 0, lessons: 0 }), 'week')
    expect(read.hasPeriod).toBe(true)
    expect(read.suggested).toBe('0')
  })

  // Owner, 2026-10-26: one stray tap should not read as "using the app". ADMIT and REFUSE both.
  it('suggests Yes only at or above the threshold', () => {
    const teacher = row('a', { usage: 1, activities: 1 })
    expect(TangyDigest.readRow(teacher, 'week', '', '3').suggested).toBe('0')
    expect(TangyDigest.readRow(row('a', { usage: 1, activities: 2 }), 'week', '', '3').suggested).toBe('1')
  })

  it('treats a missing or nonsense threshold as 1, the old rule', () => {
    const teacher = row('a', { usage: 1 })
    expect(TangyDigest.readRow(teacher, 'week', '', '').suggested).toBe('1')
    expect(TangyDigest.readRow(teacher, 'week', '', 'abc').suggested).toBe('1')
    expect(TangyDigest.readRow(teacher, 'week', '', '0').suggested).toBe('1')
    expect(TangyDigest.readRow(row('a', { usage: 0 }), 'week', '', '0').suggested).toBe('0')
  })

  it('reports a period it does carry as known', () => {
    expect(TangyDigest.readRow(row('a', { usage: 5 }), 'week').hasPeriod).toBe(true)
  })

  // A row with no inputs at all is the same kind of nothing: there was nowhere to look.
  it('treats a row with no inputs at all as unknown', () => {
    const read = TangyDigest.readRow({ teacherKey: 'k', labels: {} }, 'week')
    expect(read.hasPeriod).toBe(false)
    expect(read.suggested).toBe('')
  })
})

describe('tangy-digest — finding the location', () => {

  it('reads the named input when one is configured', () => {
    const found = TangyDigest.locationFrom(stateWith(locationPath('S1', '990002')), 'teacher')
    expect(TangyDigest.levelEntry(found, 'School').value).toBe('S1')
  })

  // - BY SHAPE when unnamed. The coach form's location input is named `teacher`, not `location`,
  // and a hard-coded name has already broken here once (`coach-summary.js:140-146`).
  it('finds the location by shape when no name is given, whatever it is called', () => {
    const state = stateWith(locationPath('S1', '990002'), 'somethingElseEntirely')
    const found = TangyDigest.locationFrom(state, '')
    expect(TangyDigest.levelEntry(found, 'School').value).toBe('S1')
  })

  // An unselected level is stored as `value: ''`, so a Teacher entry always EXISTS. Treating its
  // presence as a selection would look up a teacher whose id is the empty string.
  it('treats an unselected teacher as absent, not as an empty id', () => {
    const found = TangyDigest.locationFrom(stateWith(locationPath('S1')), 'teacher')
    expect(TangyDigest.levelEntry(found, 'Teacher')).toBeNull()
    expect(TangyDigest.levelEntry(found, 'School').value).toBe('S1')
  })

  it('returns an empty path rather than throwing when nothing is answered yet', () => {
    expect(TangyDigest.locationFrom({ items: [] }, 'teacher')).toEqual([])
    expect(TangyDigest.locationFrom(null, 'teacher')).toEqual([])
  })
})

/**
 * The vocabulary lives in the digest: the row and `rollup.meta` describe themselves and the
 * element reads whatever is there, with no hardcoded input list.
 */
describe('tangy-digest -- figures read from the digest, not from a list', () => {

  const cell = (values) => ({ week: values })

  const row = {
    teacherKey: 'guid-990003',
    label: 'test0781000002',
    labels: { profile: '990003', usage: 'test0781000002' },
    usage: cell({ n: 1, seconds: 47, days: { value: 1, approx: false } }),
    evals: cell({ n: 12, students: { value: 4, approx: false }, avgPercentage: { sum: 1134, n: 12, value: 94.5 } }),
    // An input this file has never heard of. It must appear anyway -- that is the whole point.
    assessments: cell({ n: 3 })
  }

  it('keys every measure as inputId.measure, including an input it does not know', () => {
    const read = TangyDigest.readRow(row, 'week')
    expect(read.figures).toEqual({
      'usage.n': 1, 'usage.seconds': 47, 'usage.days': 1,
      'evals.n': 12, 'evals.students': 4, 'evals.avgPercentage': 94.5,
      'assessments.n': 3
    })
  })

  // REFUSE as well as admit: the row's own bookkeeping is not a figure. Walking it blindly would
  // publish `labels` and `teacherKey` as if they were measurements.
  it('ignores the rows bookkeeping keys and any cell for another period', () => {
    const read = TangyDigest.readRow({ ...row, subgroups: { girls: row.usage } }, 'week')
    expect(Object.keys(read.figures).some(k => k.startsWith('labels'))).toBe(false)
    expect(Object.keys(read.figures).some(k => k.startsWith('teacherKey'))).toBe(false)
    expect(Object.keys(read.figures).some(k => k.startsWith('subgroups'))).toBe(false)
    expect(TangyDigest.readRow(row, 'month').figures).toEqual({})
  })

  // - Only counts. Summing `avgPercentage` (94.5) or `seconds` (47) would make the suggestion say
  // "used" for a teacher whose every count is zero.
  it('suggests on the COUNT measures alone', () => {
    expect(TangyDigest.readRow(row, 'week').suggested).toBe('1')
    const quiet = { ...row, usage: cell({ n: 0, seconds: 0 }), evals: cell({ n: 0, avgPercentage: { value: 94.5 } }), assessments: cell({ n: 0 }) }
    expect(TangyDigest.readRow(quiet, 'week').suggested).toBe('0')
  })

  it('still fills the legacy per-category props, so saved responses keep their shape', () => {
    const read = TangyDigest.readRow(row, 'week')
    expect(read.counts.usage).toBe(1)
    expect(read.counts.evals).toBe(12)
    expect(read.students).toBe(4)
    expect(read.teacherNo).toBe('990003')
  })
})

/**
 * A histogram cell is a map of counts (`{ band: n }` or `{ by: { band: n } }`), not a number;
 * it must be shown, with bands summed across the second key.
 */
describe('tangy-digest -- an age histogram is figures, not one number', () => {

  it('reads a flat histogram as one figure per band', () => {
    const row = { teacherKey: 'k', labels: {}, placement: { current: { age: { b0: 2, over: 7, never: 1 } } } }
    expect(TangyDigest.readRow(row, 'current').figures).toEqual({
      'placement.age.b0': 2, 'placement.age.over': 7, 'placement.age.never': 1
    })
  })

  // - THE TOTAL, NOT ONE KEY PER CURRICULUM GROUP. The group ids are writer-controlled and
  // unbounded, so a figure per group is a screen nobody authored and a caption nobody can label.
  it('sums the bands across the filter dimension the definition added', () => {
    const row = {
      teacherKey: 'k',
      labels: {},
      placement: { current: { age: { grade1: { b0: 2, over: 3 }, grade2: { over: 4, never: 1 } } } }
    }
    expect(TangyDigest.readRow(row, 'current').figures).toEqual({
      'placement.age.b0': 2, 'placement.age.over': 7, 'placement.age.never': 1
    })
  })

  // - COUNTS ONLY STILL MEANS `n`. A histogram band is a count, and summing it into `total` would
  // make "every child is stuck" read as "the teacher used the app".
  it('never lets a band feed the used-the-app suggestion', () => {
    const row = { teacherKey: 'k', labels: {}, placement: { current: { age: { over: 9 } } }, usage: { current: { n: 0 } } }
    expect(TangyDigest.readRow(row, 'current').suggested).toBe('0')
  })

  // A period that held entities reports an empty tally rather than an absent key (`digest.js:1213`),
  // and that is a real zero -- the school whose children have all graduated. It must not read as
  // "no figures here", which is what takes the whole row off the screen.
  it('counts an empty tally as a period that was found', () => {
    const row = { teacherKey: 'k', labels: {}, placement: { current: { age: {} } } }
    const read = TangyDigest.readRow(row, 'current')
    expect(read.hasPeriod).toBe(true)
    expect(read.figures).toEqual({})
  })

  it('still drops a cell that is neither a number nor a map of them', () => {
    const row = { teacherKey: 'k', labels: {}, placement: { current: { age: { over: 'lots' }, note: 'hello' } } }
    expect(TangyDigest.readRow(row, 'current').figures).toEqual({})
  })
})

describe('tangy-digest -- which figures are shown', () => {

  const figures = { 'usage.n': 1, 'usage.seconds': 47, 'evals.n': 12, 'evals.students': 4 }
  const meta = { labels: { usage: 'Sessions', 'usage.n': 'Sessions', 'evals.students': 'Children assessed' }, order: ['evals', 'usage'] }

  it('shows everything found when nothing is ticked, in the pipelines own order', () => {
    expect(TangyDigest.visibleKeys(figures, '', meta))
      .toEqual(['evals.n', 'evals.students', 'usage.n', 'usage.seconds'])
  })

  it('a bare input id means its count', () => {
    expect(TangyDigest.visibleKeys(figures, 'evals', meta)).toEqual(['evals.n'])
  })

  it('keeps the ticked order and drops a key the digest does not carry', () => {
    expect(TangyDigest.visibleKeys(figures, 'evals.students, usage.n, nothing.here', meta))
      .toEqual(['evals.students', 'usage.n'])
  })

  /**
   * A derived figure (`evals.students.overdue`) has no name an author can tick in `show`, so a
   * ticked key brings its derived figure with it.
   */
  it('brings a ticked keys derived overdue figure with it', () => {
    const withOverdue = { ...figures, 'evals.students.overdue': 8 }
    expect(TangyDigest.visibleKeys(withOverdue, 'evals.students, usage.n', meta))
      .toEqual(['evals.students', 'evals.students.overdue', 'usage.n'])
  })

  it('does not invent an overdue figure the digest does not carry', () => {
    expect(TangyDigest.visibleKeys(figures, 'evals.students', meta)).toEqual(['evals.students'])
  })

  // Ticking the derived key on its own still works, and it is not listed twice when both are ticked.
  it('never lists the overdue figure twice', () => {
    const withOverdue = { ...figures, 'evals.students.overdue': 8 }
    expect(TangyDigest.visibleKeys(withOverdue, 'evals.students, evals.students.overdue', meta))
      .toEqual(['evals.students', 'evals.students.overdue'])
  })

  // The caption comes from the definition. Without one the reader must still render something
  // readable, never a blank cell.
  it('captions from the digests own labels, and falls back to the id', () => {
    expect(TangyDigest.captionFor('evals.students', meta)).toBe('Children assessed')
    expect(TangyDigest.captionFor('usage.n', meta)).toBe('Sessions')
    expect(TangyDigest.captionFor('assessments.n', meta)).toBe('assessments')
    expect(TangyDigest.captionFor('assessments.days', { labels: {}, order: [] })).toBe('assessments days')
  })
})

/**
 * The module ships `client/digest-translations.js` as a fallback dictionary; the group's own
 * translation file still wins.
 */
describe('tangy-digest — the modules own translations', () => {
  const caption = (El) => El.captionFor('usage.overdue', { labels: {} })
  const DICT = { fr: { 'Due for testing': 'A evaluer' } }

  it('translates a digest string the host app has no key for', () => {
    expect(caption(loadElement({ lang: 'fr', translations: DICT }))).toBe('A evaluer')
  })

  // The admit case for the group: whoever owns the content must be able to overrule the module.
  it('lets the groups own translation win over the modules', () => {
    const translate = (s) => (s === 'Due for testing' ? 'Du pour evaluation' : s)
    expect(caption(loadElement({ lang: 'fr', translations: DICT, translate }))).toBe('Du pour evaluation')
  })

  it('renders English when the module has nothing for that language', () => {
    expect(caption(loadElement({ lang: 'ar', translations: DICT }))).toBe('Due for testing')
  })
})

/**
 * The editor serialises light DOM, so the element must use a shadow root, never host `innerHTML`.
 */
// Owner, 2026-10-26: the digest is an info header. A form with no <option> shows no buttons; the
// stored value is still the threshold's answer.
describe('no authored options means no buttons', () => {
  it('does not invent Yes/No options when the form authored none', () => {
    expect(SOURCE).not.toMatch(/t\('Yes, used'\)/)
  })
})

describe('renders into the shadow DOM, never the light DOM', () => {
  it('never assigns to the host innerHTML', () => {
    expect(SOURCE).not.toMatch(/this\.innerHTML\s*=/)
  })

  it('attaches a shadow root to render into', () => {
    expect(SOURCE).toMatch(/attachShadow\s*\(/)
  })

  // The other half of the rule: the authored `<option>` children ARE light DOM and must keep being
  // read from there. A shadow root that swallowed them would lose the form author's answers.
  it('still reads its authored options from the light DOM', () => {
    expect(SOURCE).toMatch(/this\.querySelectorAll\('option'\)/)
  })

  // Styles do not cross a shadow boundary, so a document-level stylesheet would leave the element
  // unstyled once it renders inside one.
  it('does not put its stylesheet in the document head', () => {
    expect(SOURCE).not.toMatch(/document\.head\.appendChild/)
  })
})

/**
 * "Not evaluated": students assessed at some point but not in the window, derived as `current`
 * minus the period when read. Not the Teach rule: never-assessed students are excluded (a floor).
 */
describe('tangy-digest — students not evaluated in the period', () => {
  /** A row carrying one measure in both `current` and one other period. */
  const spanning = (period, currentStudents, periodStudents, options = {}) => ({
    teacherKey: 'k',
    labels: {},
    evals: {
      current: { n: 9, students: { value: currentStudents, approx: !!options.currentApprox } },
      [period]: { n: 3, students: { value: periodStudents, approx: !!options.periodApprox } }
    }
  })

  it('counts the students seen ever but not in the period', () => {
    const read = TangyDigest.readRow(spanning('week4', 12, 4), 'week4', 'evals.students')
    expect(read.figures['evals.students.overdue']).toBe(8)
  })

  it('counts none when every student was seen in the period', () => {
    // The ADMIT case's opposite: 0 is a real answer here, not a missing figure.
    const read = TangyDigest.readRow(spanning('week4', 4, 4), 'week4', 'evals.students')
    expect(read.figures['evals.students.overdue']).toBe(0)
  })

  it('derives nothing unless the form asked for it', () => {
    const read = TangyDigest.readRow(spanning('week4', 12, 4), 'week4')
    expect(read.figures['evals.students.overdue']).toBeUndefined()
  })

  it('derives nothing when the period IS current, where the difference is zero by construction', () => {
    const read = TangyDigest.readRow(spanning('current', 12, 4), 'current', 'evals.students')
    expect(read.figures['evals.students.overdue']).toBeUndefined()
  })

  it('derives nothing when the row carries no current cell to compare against', () => {
    const row = { teacherKey: 'k', labels: {}, evals: { week4: { students: { value: 4 } } } }
    expect(TangyDigest.readRow(row, 'week4', 'evals.students').figures['evals.students.overdue'])
      .toBeUndefined()
  })

  it('derives nothing when the row does not carry the period', () => {
    const row = { teacherKey: 'k', labels: {}, evals: { current: { students: { value: 4 } } } }
    expect(TangyDigest.readRow(row, 'week4', 'evals.students').figures['evals.students.overdue'])
      .toBeUndefined()
  })

  it('derives nothing for a measure the row does not carry', () => {
    const read = TangyDigest.readRow(spanning('week4', 12, 4), 'week4', 'usage.days')
    expect(read.figures['usage.days.overdue']).toBeUndefined()
  })

  // Subtracting two approximations is not a bound, so an `approx: true` input must not be shown as exact.
  it('refuses to derive from an approximate baseline', () => {
    const read = TangyDigest.readRow(
      spanning('week4', 12, 4, { currentApprox: true }), 'week4', 'evals.students'
    )
    expect(read.figures['evals.students.overdue']).toBeUndefined()
  })

  it('refuses to derive from an approximate period', () => {
    const read = TangyDigest.readRow(
      spanning('week4', 12, 4, { periodApprox: true }), 'week4', 'evals.students'
    )
    expect(read.figures['evals.students.overdue']).toBeUndefined()
  })

  // The ADMIT case for the same control: exact on both sides is the teacher row, which is what the
  // coach actually reads. Measured on the rig 2026-10-21 — teacher 990003 carries
  // `students: {value: 4, approx: false}` in both `current` and `week4`.
  it('derives when both sides are exact', () => {
    const read = TangyDigest.readRow(
      spanning('week4', 12, 4, { currentApprox: false, periodApprox: false }),
      'week4', 'evals.students'
    )
    expect(read.figures['evals.students.overdue']).toBe(8)
  })

  // A period count above the all-time count is impossible from one pipeline, but a merged or
  // partly-compacted row can produce it. A negative "not evaluated" is nonsense on a coach's screen.
  it('never reports a negative count', () => {
    const read = TangyDigest.readRow(spanning('week4', 2, 5), 'week4', 'evals.students')
    expect(read.figures['evals.students.overdue']).toBe(0)
  })

  // It rides in `figures`, which `load()` copies to `digestCounts`, which is a serialised prop.
  // That is the whole route to CSV and MySQL, and it needs no new column.
  it('lands in figures, so it reaches the saved response', () => {
    const read = TangyDigest.readRow(spanning('week4', 12, 4), 'week4', 'evals.students')
    expect(Object.keys(read.figures)).toContain('evals.students.overdue')
  })

  // - The derived figure must not change the answer the element suggests. `total` counts `n`
  // measures only; an overdue count is not evidence the teacher used the app.
  it('does not change the suggested answer', () => {
    const quiet = {
      teacherKey: 'k',
      labels: {},
      evals: { current: { n: 0, students: { value: 9 } }, week4: { n: 0, students: { value: 0 } } }
    }
    expect(TangyDigest.readRow(quiet, 'week4', 'evals.students').suggested).toBe('0')
  })

  // `overdue-period` -- the due count gets its OWN window. Teach calls a child due after 14 days;
  // the card around it reads "the last 4 weeks". The same `period` for both made a coach read 4 where
  // the teacher read 8 (Teacher_47, 2026-10-29). The pipeline publishes `day14` for this.
  const threeWindows = {
    teacherKey: 'k',
    labels: {},
    evals: {
      current: { n: 20, students: { value: 10, approx: false } },
      week4: { n: 9, students: { value: 6, approx: false } },
      day14: { n: 3, students: { value: 2, approx: false } }
    }
  }

  it('counts against its own window when overdue-period names one', () => {
    const read = TangyDigest.readRow(threeWindows, 'week4', 'evals.students', '', 'day14')
    expect(read.figures['evals.students.overdue']).toBe(8)
  })

  it('leaves every other figure on the displayed period', () => {
    const read = TangyDigest.readRow(threeWindows, 'week4', 'evals.students', '', 'day14')
    expect(read.figures['evals.students']).toBe(6)
  })

  // Falling back to `week4` here would put the old rule back on screen under the same caption --
  // the very mismatch this attribute exists to remove. Absent is honest; a wrong number is not.
  it('derives nothing when the row does not carry the overdue window', () => {
    const { day14, ...withoutDay } = threeWindows.evals
    const read = TangyDigest.readRow({ ...threeWindows, evals: withoutDay }, 'week4', 'evals.students', '', 'day14')
    expect(read.figures['evals.students.overdue']).toBeUndefined()
  })

  it('reads the attribute and saves which window it used', () => {
    const el = new TangyDigest()
    el.setAttribute('overdue-period', 'day14')
    expect(el.overduePeriod).toBe('day14')
    expect(TangyDigest._props).toContain('overduePeriod')
  })
})

/**
 * `target` mirrors the answer onto another input. Destinations hold different value types:
 * scalar string (input/select/textarea), 'on' or '' (checkbox/toggle), Array of option states
 * (radio-buttons/checkboxes). Each stub replays the real element's reflect/render lines.
 */

/** `tangy-input.js:254-264` — the observer pushes the outer value into the inner paper-input. */
const tangyInput = (name) => {
  const el = { tagName: 'TANGY-INPUT', name, value: '', events: [] }
  el.dispatchEvent = (event) => el.events.push(event.type)
  el.screen = () => el.value
  return el
}

/** `tangy-select.js:169` — an option renders `selected` when `this.value === option.value`. */
const tangySelect = (name, options) => {
  const el = { tagName: 'TANGY-SELECT', name, value: '', events: [] }
  el.dispatchEvent = (event) => el.events.push(event.type)
  el.screen = () => options.filter(option => el.value === option)
  return el
}

/**
 * `tangy-radio-buttons.js:210-214` — `reflect()` runs `this.value.find(...)` on every observer fire
 * and hands each state to its button. A scalar here is a TypeError inside a Polymer observer, which
 * is the failure CLAUDE.md records as "correct structure, every binding blank, nothing in console".
 */
const tangyOptionGroup = (tagName, name, options) => {
  const el = {
    tagName,
    name,
    value: options.map(option => ({ name: option, label: option, value: '' })),
    events: []
  }
  el.dispatchEvent = (event) => el.events.push(event.type)
  el.screen = () => options.filter(option => {
    const state = el.value.find(candidate => candidate.name === option)
    return !!state && state.value === 'on'
  })
  return el
}

/** `tangy-checkbox.js:147-152` — `render()` ticks the box on ANY truthy value, `'0'` included. */
const tangyOnOff = (tagName, name) => {
  const el = { tagName, name, value: '', events: [] }
  el.dispatchEvent = (event) => el.events.push(event.type)
  el.screen = () => !!el.value
  return el
}

/** The item the digest and its destination share. Only this item is reachable — see `writeTarget`. */
/**
 * A `tangy-form-item`'s two lookups; `querySelector` must throw SyntaxError on a bad selector, as a browser does.
 */
const itemWith = (...children) => ({
  querySelector: (selector) => {
    const match = /^\[name="([^"]*)"\]$/.exec(selector)
    if (!match) throw new SyntaxError(`'${selector}' is not a valid selector`)
    return children.find(child => child.name === match[1]) || null
  },
  querySelectorAll: (selector) => {
    if (selector !== '[name]') throw new SyntaxError(`'${selector}' is not a valid selector`)
    return children.filter(child => child.name !== undefined)
  }
})

const digestWith = (target, item) => {
  const el = new TangyDigest()
  el.target = target
  el.closest = (selector) => (selector === 'tangy-form-item' ? item : null)
  el.renderChoices = () => {}
  el.events = []
  el.dispatchEvent = (event) => el.events.push(event.type)
  return el
}

describe('tangy-digest — writing the answer to a target input', () => {

  it('writes a scalar straight through to a text input', () => {
    const other = tangyInput('app_used')
    digestWith('app_used', itemWith(other)).select('1')
    expect(other.value).toBe('1')
    expect(other.screen()).toBe('1')
  })

  /**
   * A name is not a selector: a quote in the target must not make `querySelector` throw and leave
   * `select()` half-done, so match on the attribute instead.
   */
  it('writes to a destination whose name is not a legal selector', () => {
    const other = tangyInput('app"used')
    const digest = digestWith('app"used', itemWith(other))
    expect(() => digest.select('1')).not.toThrow()
    expect(other.value).toBe('1')
    // The half-done write is the real damage: the form must still be told.
    expect(digest.events).toEqual(['change'])
  })

  it('still writes nothing, and still throws nothing, when no name matches', () => {
    const other = tangyInput('app_used')
    const digest = digestWith('somebody_else', itemWith(other))
    expect(() => digest.select('1')).not.toThrow()
    expect(other.value).toBe('')
    expect(digest.events).toEqual(['change'])
  })

  it('selects the matching option on a select', () => {
    const other = tangySelect('app_used', ['1', '0'])
    digestWith('app_used', itemWith(other)).select('0')
    expect(other.screen()).toEqual(['0'])
  })

  // The natural destination for a Yes/No digest, and the one a scalar destroys.
  it('ticks the matching radio button and clears the others', () => {
    const other = tangyOptionGroup('TANGY-RADIO-BUTTONS', 'app_used', ['1', '0'])
    digestWith('app_used', itemWith(other)).select('1')
    expect(other.screen()).toEqual(['1'])
  })

  it('moves the radio selection when the coach overrides the suggestion', () => {
    const other = tangyOptionGroup('TANGY-RADIO-BUTTONS', 'app_used', ['1', '0'])
    const digest = digestWith('app_used', itemWith(other))
    digest.select('1')
    digest.select('0')
    expect(other.screen()).toEqual(['0'])
  })

  it('ticks only the matching box in a checkbox group', () => {
    const other = tangyOptionGroup('TANGY-CHECKBOXES', 'app_used', ['1', '0'])
    digestWith('app_used', itemWith(other)).select('0')
    expect(other.screen()).toEqual(['0'])
  })

  // - `'0'` IS A TRUTHY STRING. Written raw it ticks the box for an answer of "No, not used", and
  // the saved response carries `'0'` where every other writer of that input puts `'on'` or `''`.
  it('turns a single checkbox on for the first option and off for the second', () => {
    const on = tangyOnOff('TANGY-CHECKBOX', 'app_used')
    digestWith('app_used', itemWith(on)).select('1')
    expect(on.value).toBe('on')
    expect(on.screen()).toBe(true)

    const off = tangyOnOff('TANGY-CHECKBOX', 'app_used')
    digestWith('app_used', itemWith(off)).select('0')
    expect(off.value).toBe('')
    expect(off.screen()).toBe(false)
  })

  it('turns a toggle on and off the same way', () => {
    const on = tangyOnOff('TANGY-TOGGLE', 'app_used')
    digestWith('app_used', itemWith(on)).select('1')
    expect(on.value).toBe('on')

    const off = tangyOnOff('TANGY-TOGGLE', 'app_used')
    digestWith('app_used', itemWith(off)).select('0')
    expect(off.value).toBe('')
  })

  // - Polymer dirty-checks by reference. Mutating the array in place leaves the states correct in
  // the document and the WRONG BUTTON LIT, because `reflect` never runs.
  it('hands an option group a new array, so the observer actually fires', () => {
    const other = tangyOptionGroup('TANGY-RADIO-BUTTONS', 'app_used', ['1', '0'])
    const before = other.value
    digestWith('app_used', itemWith(other)).select('1')
    expect(other.value).not.toBe(before)
  })

  it('leaves an option the digest never offered alone', () => {
    const other = tangyOptionGroup('TANGY-RADIO-BUTTONS', 'app_used', ['1', '0', 'unknown'])
    digestWith('app_used', itemWith(other)).select('1')
    expect(other.screen()).toEqual(['1'])
  })

  it('tells the destination it changed, so the form stores the value', () => {
    const other = tangyInput('app_used')
    digestWith('app_used', itemWith(other)).select('1')
    expect(other.events).toEqual(['change'])
  })

  it('does nothing when no input in the item carries that name', () => {
    const other = tangyInput('something_else')
    expect(() => digestWith('app_used', itemWith(other)).select('1')).not.toThrow()
    expect(other.value).toBe('')
  })

  it('does nothing when the digest is outside a tangy-form-item', () => {
    expect(() => digestWith('app_used', null).select('1')).not.toThrow()
  })

  it('leaves every other input in the item untouched', () => {
    const other = tangyInput('app_used')
    const bystander = tangyInput('notes')
    digestWith('app_used', itemWith(other, bystander)).select('1')
    expect([bystander.value, bystander.events]).toEqual(['', []])
  })

  // - THE PATH THE COACH ACTUALLY SEES. The answer is pre-selected from the digest in `apply()`,
  // after the fetch resolves — nobody clicks anything. If the mirror only ran on a click, the
  // destination would be blank on screen and blank in the saved response.
  it('writes the target from the pre-selected suggestion, with no click at all', () => {
    const other = tangyOptionGroup('TANGY-RADIO-BUTTONS', 'app_used', ['1', '0'])
    const digest = digestWith('app_used', itemWith(other))
    digest.period = 'week'
    digest.apply(row('990003', { usage: 3 }), { labels: {}, order: [] })
    expect(digest.digestSuggested).toBe('1')
    expect(other.screen()).toEqual(['1'])
  })

  // Owner, 2026-10-26: a saved response shows "the data at the time the screen was loaded".
  // tangy-form restores the saved props (`setProps`) BEFORE the digest fetch resolves, so `apply`
  // is where a fresh read would overwrite them.
  it('keeps the figures saved with a submitted response instead of reading the digest again', () => {
    const digest = digestWith('', { locked: true, querySelectorAll: () => [] })
    digest.period = 'week'
    Object.assign(digest, { digestFound: true, digestCounts: { 'usage.n': 7 }, value: '1' })
    digest.apply(row('990003', { usage: 0 }), { labels: {}, order: [] })
    expect(digest.digestCounts).toEqual({ 'usage.n': 7 })
    expect(digest.value).toBe('1')
  })

  // Owner, 2026-10-26: "if a coach asks the teacher to sync ... this should be updated as long as
  // the form is still complete false". A draft always shows the newest digest, figures or not.
  it('refreshes a draft that already showed figures', () => {
    const digest = digestWith('', { locked: false, querySelectorAll: () => [] })
    digest.period = 'week'
    Object.assign(digest, { digestFound: true, digestCounts: { 'usage.n': 7 }, value: '1' })
    digest.apply(row('990003', { usage: 0 }), { labels: {}, order: [] })
    expect(digest.digestCounts['usage.n']).toBe(0)
    // With no buttons the value is the digest's answer, not the coach's, so it follows the refresh.
    expect(digest.value).toBe('0')
  })

  // MEASURED 2026-10-26 on qa b152324e: a reopened submitted form kept its figures but captioned
  // them "usage", "evals students" -- the captions live in the digest's meta, which the freeze
  // skipped. Captions are vocabulary, not evidence, so they still come from the digest.
  it('still captions the frozen figures from the digest', () => {
    const digest = digestWith('', { locked: true, querySelectorAll: () => [] })
    digest.period = 'week'
    Object.assign(digest, { digestFound: true, digestCounts: { 'usage.n': 7 } })
    const meta = { labels: { 'usage.n': 'Number of times app used' }, order: ['usage'] }
    digest.apply(row('990003', { usage: 0 }), meta)
    expect(digest._meta).toEqual(meta)
    expect(digest.digestCounts).toEqual({ 'usage.n': 7 })
  })

  it('keeps a submitted response empty when no figures were on screen then', () => {
    const digest = digestWith('', { locked: true, querySelectorAll: () => [] })
    digest.period = 'week'
    digest.apply(row('990003', { usage: 5 }), { labels: {}, order: [] })
    expect(digest.digestFound).toBe(false)
    expect(digest.value).toBe('')
  })

  // ADMIT: a draft that showed nothing still picks figures up after the coach syncs.
  it('still reads the digest on an open draft that has no figures yet', () => {
    const digest = digestWith('', { locked: false, querySelectorAll: () => [] })
    digest.period = 'week'
    digest.apply(row('990003', { usage: 5 }), { labels: {}, order: [] })
    expect(digest.digestCounts['usage.n']).toBe(5)
    expect(digest.value).toBe('1')
  })

  it('does not write the target when the coach already answered', () => {
    const other = tangyOptionGroup('TANGY-RADIO-BUTTONS', 'app_used', ['1', '0'])
    const digest = digestWith('app_used', itemWith(other))
    digest.period = 'week'
    digest._options = [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }]
    digest.value = '0'
    digest.apply(row('990003', { usage: 3 }), { labels: {}, order: [] })
    expect(other.screen()).toEqual([])
  })
})

/**
 * The period picker, specced as a pure static (the parse; the `<select>` is a browser check).
 * Labels are returned as translation keys, not text, since resolving them needs `window`.
 */
describe('tangy-digest — the period picker', () => {
  it('is absent unless a form asks for it, so no existing form changes', () => {
    expect(TangyDigest.periodOptions('')).toEqual([])
    expect(TangyDigest.periodOptions(null)).toEqual([])
  })

  it('names each period and the window it covers', () => {
    expect(TangyDigest.periodOptions('week,week4,month,current')).toEqual([
      { value: 'week', labelKey: 'this week', noteKey: 'Monday to today' },
      { value: 'week4', labelKey: 'the last 4 weeks', noteKey: 'From Monday 3 weeks ago to today' },
      { value: 'month', labelKey: 'this month', noteKey: 'From the 1st of the month to today' },
      { value: 'current', labelKey: 'in total', noteKey: 'Everything up to today' }
    ])
  })

  // The label rule is read off the key (`'week' + n`), not hardcoded at four weeks.
  it('reads the week count off the key rather than assuming four', () => {
    expect(TangyDigest.periodOptions('week2,week6')).toEqual([
      { value: 'week2', labelKey: 'the last 2 weeks', noteKey: '' },
      { value: 'week6', labelKey: 'the last 6 weeks', noteKey: '' }
    ])
  })

  it('lets a form author override the label in its own language', () => {
    expect(TangyDigest.periodOptions('week|Wiki hii,current|Kwa jumla')).toEqual([
      { value: 'week', labelKey: 'Wiki hii', noteKey: 'Monday to today' },
      { value: 'current', labelKey: 'Kwa jumla', noteKey: 'Everything up to today' }
    ])
  })

  it('falls back to the raw key for a period it has no name for', () => {
    expect(TangyDigest.periodOptions('2026-W43, day14 ,')).toEqual([
      { value: '2026-W43', labelKey: '2026-W43', noteKey: '' },
      { value: 'day14', labelKey: 'the last 14 days', noteKey: '' }
    ])
  })

  // The period mark follows the window on screen: `apply()` keeps an existing answer on load but
  // must overwrite it on a deliberate switch.
  it('re-marks the response from the window the coach switched to', () => {
    const El = loadElement()
    const element = new El()
    const twoWindows = {
      teacherKey: 'k',
      labels: { profile: '990002' },
      usage: { week: { n: 0 }, week4: { n: 5 } }
    }
    // An authored choice input, which is the case that failed: with no options the value is the
    // digest's and was already re-read on every switch.
    element._options = [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }]
    element.period = 'week'
    element.apply(twoWindows, { labels: {}, order: [] })
    expect(element.value).toBe('0')

    element.switchPeriod('week4')
    expect(element.value).toBe('1')
    expect(element.period).toBe('week4')
  })

  // The other half of the same rule: a window the row does not carry produced NO mark, so there is
  // nothing to re-apply and the coach's answer stands rather than being blanked by an empty window.
  it('leaves the answer alone when the window it switched to has no figures', () => {
    const El = loadElement()
    const element = new El()
    const oneWindow = { teacherKey: 'k', labels: { profile: '990002' }, usage: { week: { n: 5 } } }
    element._options = [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }]
    element.period = 'week'
    element.apply(oneWindow, { labels: {}, order: [] })
    expect(element.value).toBe('1')

    element.switchPeriod('month')
    expect(element.digestFound).toBe(false)
    expect(element.value).toBe('1')
  })

  // A window with no figures must not take the period menu away with it: the menu is the only way
  // back to a window that has figures.
  it('keeps the period menu on screen when the chosen window has no figures', () => {
    const El = loadElement()
    const element = new El()
    const kids = []
    const box = { textContent: '', appendChild (c) { kids.push(c) } }
    element.shadowRoot = { querySelector: () => box }
    const menu = { menu: true }
    element.buildPeriodSelect = () => menu
    element.periods = 'week,month'
    element.period = 'week'
    element.apply({ teacherKey: 'k', labels: { profile: '990002' }, usage: { week: { n: 5 } } }, { labels: {}, order: [] })

    kids.length = 0
    element.switchPeriod('month')
    expect(element.digestFound).toBe(false)
    const lines = kids.filter(k => k && k.className === 'tdu-who')
    expect(lines.length).toBe(1)
    expect(kids.some(k => k && k.className === 'tdu-empty')).toBe(true)
  })

  /**
   * A saved (complete or locked) response cannot be re-cut: `switchPeriod` must not change its
   * period or answer.
   */
  const frozenForm = () => {
    const state = { form: { complete: false }, items: [] }
    return { state, form: { store: { getState: () => state } } }
  }

  it('refuses to switch the window once the response is saved', () => {
    const frozen = frozenForm()
    const El = loadElement({ form: frozen.form })
    const element = new El()
    element._options = [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }]
    element.period = 'week'
    element.apply({ teacherKey: 'k', labels: { profile: '990002' }, usage: { week: { n: 0 }, week4: { n: 5 } } }, { labels: {}, order: [] })
    expect(element.value).toBe('0')

    frozen.state.form.complete = true
    element.switchPeriod('week4')
    expect(element.period).toBe('week')
    expect(element.value).toBe('0')
  })

  // The same rule by the other door: `tangy-form-item.locked` is read-only, not complete.
  it('refuses to switch the window on a locked item', () => {
    const El = loadElement()
    const element = new El()
    const item = { locked: false }
    element.closest = (selector) => (selector === 'tangy-form-item' ? item : null)
    element._options = [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }]
    element.period = 'week'
    element.apply({ teacherKey: 'k', labels: { profile: '990002' }, usage: { week: { n: 0 }, week4: { n: 5 } } }, { labels: {}, order: [] })
    expect(element.value).toBe('0')

    item.locked = true
    element.switchPeriod('week4')
    expect(element.period).toBe('week')
    expect(element.value).toBe('0')
  })

  // Switching the window repaints in place, so the summary box needs `aria-live` (source assertion, no DOM).
  it('announces the repainted figures to a screen reader', () => {
    expect(SOURCE).toMatch(/class="tdu-summary"\s+aria-live="polite"/)
  })
})

describe('tangy-digest -- the stuck children', () => {
  const age = { g1: { over: 1 }, g2: { over: 2, b0: 1 } }
  const row = (extra = {}) => ({ teacherKey: 'k', labels: {}, placement: { current: { age } }, ...extra })

  test('a window other than current still carries the histogram, read from current', () => {
    const read = TangyDigest.readRow(row({ usage: { week4: { n: 2 } } }), 'week4')
    expect(read.figures['placement.age.over']).toBe(3)
    expect(read.figures['placement.age.b0']).toBe(1)
    expect(read.figures['usage.n']).toBe(2)
  })

  test('the current window counts each band once', () => {
    const read = TangyDigest.readRow(row(), 'current')
    expect(read.figures['placement.age.over']).toBe(3)
    expect(read.figures['placement.age.b0']).toBe(1)
  })
})

describe('tangy-digest -- the last sync date', () => {
  const AT = Date.UTC(2026, 11, 16, 12, 0, 0)
  const row = (sync, extra = {}) => ({ teacherKey: 'k', labels: {}, sync: { current: { since: sync } }, ...extra })

  test('a window other than current still carries the last sync, read from current', () => {
    const read = TangyDigest.readRow(row({ at: AT, value: AT }, { usage: { week4: { n: 2 } } }), 'week4')
    expect(read.figures['sync.since']).toBe(AT)
    expect(read.figures['usage.n']).toBe(2)
  })

  test('the current window carries it too', () => {
    expect(TangyDigest.readRow(row({ at: AT, value: AT }), 'current').figures['sync.since']).toBe(AT)
  })

  test('a since that is not an instant is not a date', () => {
    expect(TangyDigest.readRow(row({ at: AT, value: 'grade2-2herufi' }), 'week4').figures).toEqual({})
  })

  test('the last sync is not activity: it never makes a teacher count as using the app', () => {
    expect(TangyDigest.readRow(row({ at: AT, value: AT }, { usage: { week4: { n: 0 } } }), 'week4', '', '1').suggested).toBe('0')
  })

  test('is shown as day Month, year', () => {
    expect(TangyDigest.figureText('sync.since', AT, 'en')).toBe('16 December, 2026')
  })

  test('names the month in the app language', () => {
    expect(TangyDigest.figureText('sync.since', AT, 'sw')).toBe('16 Desemba, 2026')
  })

  test('no locale is the tablet locale', () => {
    const month = new Date(AT).toLocaleDateString(undefined, { month: 'long' })
    expect(TangyDigest.figureText('sync.since', AT, undefined)).toBe('16 ' + month + ', 2026')
  })

  test('the card asks the app for the locale, so every date on the tablet shares one rule', () => {
    expect(SOURCE).toMatch(/figureText\(key, n, window\.T && window\.T\.dateLocale \? window\.T\.dateLocale\(\) : undefined\)/)
    expect(SOURCE).not.toMatch(/replace\('_', '-'\)/)
  })

  test('ADMIT: every other figure is still a number', () => {
    expect(TangyDigest.figureText('evals.avgPercentage', 94.15384615384616, 'en')).toBe('94.15')
  })

  test('is captioned with the input label', () => {
    expect(TangyDigest.captionFor('sync.since', { labels: { sync: 'Last sync' }, order: [] })).toBe('Last sync')
  })

  test('the form ticks it by name', () => {
    const figures = { 'usage.n': 1, 'sync.since': AT }
    expect(TangyDigest.visibleKeys(figures, 'usage.n,sync.since', { labels: {}, order: [] })).toEqual(['usage.n', 'sync.since'])
  })
})

describe('tangy-digest -- the last sync caption ships translated', () => {
  const shipped = () => {
    const context = {}
    context.window = context
    vm.createContext(context)
    vm.runInContext(fs.readFileSync(path.join(__dirname, 'client', 'digest-translations.js'), 'utf8'), context)
    return context.tangyDigestTranslations
  }
  const meta = { labels: { sync: 'Last sync' }, order: [] }

  test.each([['sw', 'Usawazishaji wa mwisho'], ['fr', 'Dernière synchronisation'], ['es_gt', 'Última sincronización']])(
    '%s', (lang, words) => {
      expect(loadElement({ lang, translations: shipped() }).captionFor('sync.since', meta)).toBe(words)
    })
})
