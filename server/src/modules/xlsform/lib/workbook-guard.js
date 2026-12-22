// Guards an uploaded XLSForm workbook before and after exceljs reads it.
// Uploads come from authenticated but untrusted users.
//
// checkZip runs on the raw upload, BEFORE exceljs: exceljs inflates every
// entry fully and jszip checks sizes only afterwards, and the sizes a zip
// declares can lie. So every entry is really inflated here against the total
// budget (zlib maxOutputLength), and anything ambiguous between zip parsers
// (a second end-of-central-directory record, ZIP64) is refused.
//
// checkShape runs on readWorkbook's output ({ survey, choices, settings }),
// before conversion.
const zlib = require('zlib')

class GuardError extends Error {
  constructor (code) {
    super(code)
    this.name = 'GuardError'
    this.code = code
  }
}

function capFromEnv (name, fallback) {
  const n = Number(process.env[name])
  return Number.isSafeInteger(n) && n > 0 ? n : fallback
}

const CAPS = {
  maxEntries: capFromEnv('T_XLSFORM_MAX_ENTRIES', 1000),
  maxUncompressed: capFromEnv('T_XLSFORM_MAX_UNCOMPRESSED', 50 * 1024 * 1024),
  maxRatio: capFromEnv('T_XLSFORM_MAX_RATIO', 100),
  maxRows: capFromEnv('T_XLSFORM_MAX_ROWS', 5000),
  maxCell: capFromEnv('T_XLSFORM_MAX_CELL', 10000)
}

const EOCD_SIG = 0x06054b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const CENTRAL_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50
const EOCD_SIG_BYTES = Buffer.from([0x50, 0x4b, 0x05, 0x06])
const MAX32 = 0xFFFFFFFF

// The EOCD is the record whose comment runs exactly to the end of the buffer.
// More than one such candidate is ambiguous between parsers: refused.
function findEocd (buf) {
  const stop = Math.max(0, buf.length - 22 - 0xFFFF)
  let found = -1
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      if (found >= 0) throw new GuardError('NOT_XLSX')
      found = i
    }
  }
  return found
}

function inflatedLength (method, data, remaining) {
  if (method === 0) return data.length
  // remaining + 1 so "exactly at the cap" and "over the cap" are told apart.
  try {
    return zlib.inflateRawSync(data, { maxOutputLength: remaining + 1 }).length
  } catch (e) {
    if (e instanceof RangeError || e.code === 'ERR_BUFFER_TOO_LARGE') throw new GuardError('TOO_LARGE')
    throw new GuardError('NOT_XLSX') // truncated or corrupt deflate stream
  }
}

function checkZip (buf, caps = CAPS) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new GuardError('NOT_XLSX')
  const eocd = findEocd(buf) // .xls (OLE2), PDFs and random bytes have none
  if (eocd < 0) throw new GuardError('NOT_XLSX')
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === ZIP64_LOCATOR_SIG) throw new GuardError('ZIP64')
  // jszip takes the LAST EOCD signature in the buffer. Any later one (in the
  // comment, or straddling the comment-length field) would make it read a
  // different directory from the one checked here.
  if (buf.lastIndexOf(EOCD_SIG_BYTES) !== eocd) throw new GuardError('NOT_XLSX')

  const disk = buf.readUInt16LE(eocd + 4)
  const cdDisk = buf.readUInt16LE(eocd + 6)
  const entriesHere = buf.readUInt16LE(eocd + 8)
  const entries = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (entries === 0xFFFF || entriesHere === 0xFFFF || cdSize === MAX32 || cdOffset === MAX32) throw new GuardError('ZIP64')
  if (disk !== 0 || cdDisk !== 0 || entriesHere !== entries) throw new GuardError('NOT_XLSX')
  if (entries > caps.maxEntries) throw new GuardError('TOO_MANY_ENTRIES')
  // The central directory must end exactly where the EOCD starts: no gap for a
  // second directory or a ZIP64 record.
  if (cdOffset + cdSize !== eocd) throw new GuardError('NOT_XLSX')

  let p = cdOffset
  let total = 0
  for (let n = 0; n < entries; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CENTRAL_SIG) throw new GuardError('NOT_XLSX')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const rawSize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    if (compSize === MAX32 || rawSize === MAX32 || local === MAX32) throw new GuardError('ZIP64')
    if (flags & 1) throw new GuardError('NOT_XLSX') // encrypted: not a zip of xml
    if (method !== 0 && method !== 8) throw new GuardError('NOT_XLSX')
    p += 46 + nameLen + extraLen + commentLen
    if (p > eocd) throw new GuardError('NOT_XLSX')

    if (local + 30 > cdOffset || buf.readUInt32LE(local) !== LOCAL_SIG) throw new GuardError('NOT_XLSX')
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    if (start + compSize > cdOffset) throw new GuardError('NOT_XLSX')

    // Declared rawSize is ignored on purpose: the real inflate is the measure.
    total += inflatedLength(method, buf.subarray(start, start + compSize), caps.maxUncompressed - total)
    if (total > caps.maxUncompressed) throw new GuardError('TOO_LARGE')
  }
  if (p !== eocd) throw new GuardError('NOT_XLSX')
  if (total / buf.length > caps.maxRatio) throw new GuardError('RATIO')
}

function checkCells (row, maxCell) {
  for (const [key, value] of Object.entries(row || {})) {
    if (key.length > maxCell) throw new GuardError('CELL_TOO_LONG')
    // A translated column is { lang: text }; everything else is a string (or __row).
    const texts = value && typeof value === 'object' ? Object.values(value) : [value]
    for (const t of texts) {
      if (typeof t === 'string' && t.length > maxCell) throw new GuardError('CELL_TOO_LONG')
    }
  }
}

function checkShape (parsed, caps = CAPS) {
  const survey = parsed.survey || []
  const choiceRows = Object.values(parsed.choices || {}).flat()
  const sheetRows = Object.values(parsed.sheets || {}).flatMap((s) => s.rows || [])
  if (survey.length > caps.maxRows || choiceRows.length > caps.maxRows || sheetRows.length > caps.maxRows) throw new GuardError('TOO_MANY_ROWS')
  for (const row of [...survey, ...choiceRows, ...sheetRows, parsed.settings]) checkCells(row, caps.maxCell)
}

module.exports = { CAPS, checkZip, checkShape, GuardError }
