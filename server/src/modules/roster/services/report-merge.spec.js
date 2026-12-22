const { createReport, count, addError, finalize, mergePersonRows, OUTCOME } = require('./report')

describe('mergePersonRows -- one person in several rows still reconciles (review 2026-11-09, I-1)', () => {
  it("folds a decided person's extra rows into her one outcome", () => {
    const report = createReport()
    count(report, OUTCOME.CREATED)
    mergePersonRows(report, { rows: 2, errored: 0, decided: 1 })
    expect(() => finalize(report, 2)).not.toThrow()
  })

  it("folds a refused person's rows that carry no error of their own", () => {
    const report = createReport()
    addError(report, { row: {}, rowIndex: 1, code: 'SCHOOL_NOT_FOUND' })
    mergePersonRows(report, { rows: 2, errored: 1, decided: 0 })
    expect(() => finalize(report, 2)).not.toThrow()
  })

  it('folds NOTHING for a person with no outcome and no error -- finalize still catches her as dropped', () => {
    const report = createReport()
    mergePersonRows(report, { rows: 2, errored: 0, decided: 0 })
    expect(() => finalize(report, 2)).toThrow(/does not reconcile/)
  })
})
