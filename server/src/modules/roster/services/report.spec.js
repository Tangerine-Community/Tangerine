const { createReport, count, addError, finalize, shouldRefuse, OUTCOME } = require('./report')

describe('finalize', () => {
  it('reconciles when every row is accounted for', () => {
    const report = createReport()
    count(report, OUTCOME.CREATED)
    count(report, OUTCOME.UNCHANGED)
    addError(report, { rowIndex: 2, code: 'SCHOOL_NOT_FOUND' })

    expect(() => finalize(report, 3)).not.toThrow()
  })

  it('still catches a genuinely lost row', () => {
    // The assertion's whole purpose. A row that is neither applied nor reported is a server bug.
    const report = createReport()
    count(report, OUTCOME.CREATED)

    expect(() => finalize(report, 2)).toThrow(/does not reconcile/)
  })

  /**
   * `OPTION_VALUE_UNMAPPED` is reported once per distinct bad value, not per row, so it must not be counted against the row total.
   */
  it('does not count a file-level error as a row', () => {
    const report = createReport()
    count(report, OUTCOME.CREATED)
    count(report, OUTCOME.CREATED)
    addError(report, { code: 'OPTION_VALUE_UNMAPPED', field: 'gender', value: 'F' })
    addError(report, { code: 'OPTION_VALUE_UNMAPPED', field: 'gender', value: 'M' })

    expect(() => finalize(report, 2)).not.toThrow()
  })

  it('refuses the batch anyway, so nothing is applied on a file-level error', () => {
    // Not counting them as rows must not soften them: the rows would otherwise be written with the field
    // blank and counted as successes.
    const report = createReport()
    count(report, OUTCOME.CREATED)
    addError(report, { code: 'OPTION_VALUE_UNMAPPED', field: 'gender', value: 'F' })

    finalize(report, 1)
    expect(shouldRefuse(report)).toBe(true)
  })

  /**
   * A copied line fails two duplicate rules at once (two errors, one row); rows must be counted, not error entries.
   */
  it('counts a row with two errors as one row', () => {
    const report = createReport()
    count(report, OUTCOME.CREATED)
    addError(report, { rowIndex: 1, code: 'DUPLICATE_SIS_ID' })
    addError(report, { rowIndex: 1, code: 'DUPLICATE_STUDENT_NUM' })

    expect(() => finalize(report, 2)).not.toThrow()
    expect(report.errors).toHaveLength(2)
  })

  it('still catches a row that was both applied and refused', () => {
    // Counting rows rather than entries must not blunt the assertion: one row created AND in error is
    // still two outcomes for one row.
    const report = createReport()
    count(report, OUTCOME.CREATED)
    addError(report, { rowIndex: 0, code: 'SCHOOL_NOT_FOUND' })

    expect(() => finalize(report, 1)).toThrow(/does not reconcile/)
  })

  it('counts an error located only by source line, since that is a real row', () => {
    const report = createReport()
    addError(report, { row: { _sourceLine: 7 }, code: 'SOURCED_ID_REQUIRED' })

    expect(() => finalize(report, 1)).not.toThrow()
  })
})
