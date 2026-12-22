/**
 * The one place an export turns a date into text: ISO 8601 in UTC, e.g. `2026-11-26T15:04:05.000Z`.
 * The `*Unixtime` millisecond columns stay raw. Accepts ms (number or string), a date string or a Date;
 * missing or unreadable is an empty cell, never "now".
 */
function exportDatetime (value) {
  if (value === undefined || value === null || value === '') { return '' }
  const ms = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
  const date = ms instanceof Date ? ms : new Date(ms)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

module.exports = { exportDatetime }
