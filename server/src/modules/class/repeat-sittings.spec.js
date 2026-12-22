/**
 * Re-sits of one section of a Teach assessment: each re-sit is its own record pointing back with `repeatOf`.
 * The helpers decide which form allows re-sits, how sittings are pooled, and how eval-log lines are named.
 */
const {
  isRepeat, repeatSettings, repeatsLeft, poolSittings, repeatNumber, evalLogId,
} = require('../../../../client/src/app/class/_services/repeat-sittings.ts')

const row = (over) => Object.assign({ studentId: 's1', formId: 'sec1', _id: 'main', startDatetime: 100, scorePercentageCorrect: 50 }, over)

describe('repeatSettings', () => {
  it('reads repeatable and maxRepeats off a forms.json entry', () => {
    expect(repeatSettings({ id: 'f', repeatable: true, maxRepeats: 2 })).toEqual({ repeatable: true, maxRepeats: 2 })
  })
  it('treats a missing maxRepeats as unlimited', () => {
    expect(repeatSettings({ id: 'f', repeatable: true })).toEqual({ repeatable: true, maxRepeats: null })
  })
  it('is off for a form that does not say repeatable, whatever maxRepeats says', () => {
    expect(repeatSettings({ id: 'f', maxRepeats: 3 })).toEqual({ repeatable: false, maxRepeats: null })
    expect(repeatSettings(undefined)).toEqual({ repeatable: false, maxRepeats: null })
  })
  it('only counts a literal true, not a truthy string', () => {
    expect(repeatSettings({ id: 'f', repeatable: 'false' }).repeatable).toBe(false)
  })
})

describe('repeatsLeft', () => {
  it('allows a re-sit while under the limit', () => {
    expect(repeatsLeft({ repeatable: true, maxRepeats: 2 }, 1)).toBe(1)
  })
  it('refuses once the limit is used up', () => {
    expect(repeatsLeft({ repeatable: true, maxRepeats: 2 }, 2)).toBe(0)
  })
  it('is unlimited when maxRepeats is absent', () => {
    expect(repeatsLeft({ repeatable: true, maxRepeats: null }, 50)).toBe(Infinity)
  })
  it('is zero for a form that is not repeatable', () => {
    expect(repeatsLeft({ repeatable: false, maxRepeats: null }, 0)).toBe(0)
  })
})

describe('isRepeat', () => {
  it('is true only for a record that names its main record', () => {
    expect(isRepeat({ _id: 'r', repeatOf: 'main' })).toBe(true)
    expect(isRepeat({ _id: 'main' })).toBe(false)
    expect(isRepeat(null)).toBe(false)
  })
})

describe('poolSittings', () => {
  it('leaves a child with one sitting per section exactly as today', () => {
    const rows = [row({}), row({ formId: 'sec2' }), row({ studentId: 's2' })]
    const out = poolSittings(rows)
    expect(out.map(r => [r.studentId, r.formId, r._id])).toEqual([['s1', 'sec1', 'main'], ['s1', 'sec2', 'main'], ['s2', 'sec1', 'main']])
    expect(out[0].sittings.length).toBe(1)
  })

  it('gives one row per child and section, the LATEST sitting, with every sitting attached in order', () => {
    const rows = [
      row({ _id: 'r2', repeatOf: 'main', startDatetime: 300, scorePercentageCorrect: 90 }),
      row({}),
      row({ _id: 'r1', repeatOf: 'main', startDatetime: 200, scorePercentageCorrect: 70 }),
    ]
    const out = poolSittings(rows)
    expect(out.length).toBe(1)
    expect(out[0]._id).toBe('r2')
    expect(out[0].scorePercentageCorrect).toBe(90)
    expect(out[0].sittings.map(s => s._id)).toEqual(['main', 'r1', 'r2'])
  })

  it('puts the main record first even when its record was started after a re-sit record', () => {
    // The main record's start time is when the FIRST section was sat, which says nothing about this
    // section. A re-sit only exists once this section was sat in the main record, so main is first.
    const rows = [row({ _id: 'r1', repeatOf: 'main', startDatetime: 50 }), row({ startDatetime: 900 })]
    expect(poolSittings(rows)[0].sittings.map(s => s._id)).toEqual(['main', 'r1'])
  })

  it('keeps children apart', () => {
    const rows = [row({}), row({ studentId: 's2', _id: 'm2' }), row({ _id: 'r1', repeatOf: 'main', startDatetime: 200 })]
    const out = poolSittings(rows)
    expect(out.map(r => r._id)).toEqual(['r1', 'm2'])
  })

  it('drops the undefined rows transformResultSet emits for sections a record does not hold', () => {
    expect(poolSittings([undefined, row({}), undefined]).length).toBe(1)
  })
})

describe('repeatNumber', () => {
  const main = { _id: 'main', startUnixtime: 100 }
  const r1 = { _id: 'r1', repeatOf: 'main', repeatSection: 'sec1', startUnixtime: 200 }
  const r2 = { _id: 'r2', repeatOf: 'main', repeatSection: 'sec1', startUnixtime: 300 }
  const other = { _id: 'o', repeatOf: 'main', repeatSection: 'sec2', startUnixtime: 150 }

  it('is 1 for the main record', () => {
    expect(repeatNumber(main, [main, r1, r2])).toBe(1)
  })
  it('numbers re-sits of one section from 2, by the date each was done', () => {
    expect(repeatNumber(r1, [r2, main, r1, other])).toBe(2)
    expect(repeatNumber(r2, [r2, main, r1, other])).toBe(3)
  })
  it('does not count re-sits of another section', () => {
    expect(repeatNumber(other, [r1, r2, other])).toBe(2)
  })
  it('counts the record itself even before it is among the siblings read back', () => {
    expect(repeatNumber(r2, [r1])).toBe(3)
  })
})

describe('evalLogId', () => {
  it('keeps today\'s name for the first sitting', () => {
    expect(evalLogId('s1', 'form-x', 'sec1', 1)).toBe('student-log_s1_form-x_sec1')
  })
  it('adds _r2, _r3 for re-sits', () => {
    expect(evalLogId('s1', 'form-x', 'sec1', 2)).toBe('student-log_s1_form-x_sec1_r2')
    expect(evalLogId('s1', 'form-x', 'sec1', 3)).toBe('student-log_s1_form-x_sec1_r3')
  })
})
