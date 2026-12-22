/**
 * Every export writes readable date columns through `exportDatetime` as ISO 8601 UTC
 * (`2026-11-26T15:04:05.000Z`); the millisecond `*Unixtime` columns stay raw.
 */
const fs = require('fs')
const path = require('path')
const { exportDatetime } = require('./export-date.js')

describe('exportDatetime', () => {
  it('writes milliseconds as ISO 8601 in UTC', () => {
    expect(exportDatetime(Date.UTC(2026, 10, 26, 15, 4, 5))).toBe('2026-11-26T15:04:05.000Z')
  })

  it('keeps the afternoon: 15:00 is not written as 03:00', () => {
    expect(exportDatetime(Date.UTC(2026, 10, 26, 15, 0, 0))).toContain('T15:00:00')
  })

  it('accepts milliseconds stored as a string', () => {
    expect(exportDatetime(String(Date.UTC(2026, 10, 26, 15, 4, 5)))).toBe('2026-11-26T15:04:05.000Z')
  })

  it('accepts a stored date string and rewrites it in the one format', () => {
    expect(exportDatetime('2026-11-26T17:04:05+02:00')).toBe('2026-11-26T15:04:05.000Z')
  })

  it('accepts a Date', () => {
    expect(exportDatetime(new Date(Date.UTC(2026, 10, 26)))).toBe('2026-11-26T00:00:00.000Z')
  })

  it.each([undefined, null, '', 'not a date', NaN])('writes an empty cell for %p, never the export time', (v) => {
    expect(exportDatetime(v)).toBe('')
  })
})

describe('the exports use exportDatetime and format no dates of their own', () => {
  const modules = path.join(__dirname, '..', 'modules')
  const exporters = ['csv', 'logstash', 'dat-output', 'mysql-js', 'mysql', 'rshiny', 'synapse']
    .map(m => path.join(modules, m, 'index.js'))

  it.each(exporters)('%s', (file) => {
    const src = fs.readFileSync(file, 'utf8')
    expect(src).not.toMatch(/\.toISOString\(|\.toLocaleString\(|\.toLocaleDateString\(|require\(['"]moment['"]\)|\.format\(['"]/)
  })

  it.each([['csv', 2], ['logstash', 1], ['dat-output', 1], ['mysql-js', 2]])('%s writes its date columns through it', (m, atLeast) => {
    const src = fs.readFileSync(path.join(modules, m, 'index.js'), 'utf8')
    expect((src.match(/exportDatetime\(/g) || []).length).toBeGreaterThanOrEqual(atLeast)
  })
})
