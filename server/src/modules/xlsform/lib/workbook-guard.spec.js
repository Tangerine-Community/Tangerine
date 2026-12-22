const crypto = require('crypto')
const JSZip = require('jszip')
const { buildWorkbook } = require('./engine/xlsform/write.js')
const { readWorkbook } = require('./engine/xlsform/read.js')
const { CAPS, checkZip, checkShape, GuardError } = require('./workbook-guard.js')

const MB = 1024 * 1024
const zipOf = (files) => {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(files)) zip.file(name, data)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
const codeOf = (fn) => {
  try { fn() } catch (e) { return e instanceof GuardError ? e.code : 'NOT A GUARD ERROR: ' + e.message }
  return 'ADMITTED'
}

// Overwrite a 32-bit field in every local and central header (both carry the sizes).
function patchUncompressedSize (buf, size) {
  const out = Buffer.from(buf)
  for (let i = 0; i < out.length - 4; i++) {
    const sig = out.readUInt32LE(i)
    if (sig === 0x04034b50) out.writeUInt32LE(size, i + 22)
    if (sig === 0x02014b50) out.writeUInt32LE(size, i + 24)
  }
  return out
}

describe('workbook guard: CAPS', () => {
  test('defaults are the agreed values', () => {
    expect(CAPS).toEqual({ maxEntries: 1000, maxUncompressed: 50 * MB, maxRatio: 100, maxRows: 5000, maxCell: 10000 })
  })

  test('env overrides a cap; an invalid env value falls back to the default', () => {
    const saved = { ...process.env }
    process.env.T_XLSFORM_MAX_ROWS = '42'
    process.env.T_XLSFORM_MAX_CELL = 'lots'
    process.env.T_XLSFORM_MAX_RATIO = '-3'
    let caps
    jest.isolateModules(() => { caps = require('./workbook-guard.js').CAPS })
    process.env = saved
    expect(caps.maxRows).toBe(42)
    expect(caps.maxCell).toBe(10000)
    expect(caps.maxRatio).toBe(100)
  })
})

describe('workbook guard: checkZip', () => {
  test('ADMITS a valid workbook built by the engine', async () => {
    const buf = await buildWorkbook({
      survey: [{ type: 'text', name: 'pupil', label: { en: 'Pupil' } }],
      choices: { yesno: [{ list_name: 'yesno', name: 'yes', label: { en: 'Yes' } }] },
      settings: { form_id: 'f1', form_title: 'Invented' }
    })
    expect(codeOf(() => checkZip(Buffer.from(buf)))).toBe('ADMITTED')
  })

  test('a 60 MB entry of zeros is TOO_LARGE', async () => {
    const buf = await zipOf({ 'xl/big.xml': Buffer.alloc(60 * MB) })
    expect(codeOf(() => checkZip(buf))).toBe('TOO_LARGE')
  })

  test('an entry whose headers UNDERSTATE its size is still refused by the real inflate', async () => {
    const lying = patchUncompressedSize(await zipOf({ 'xl/big.xml': Buffer.alloc(60 * MB) }), 10)
    expect(['TOO_LARGE', 'RATIO']).toContain(codeOf(() => checkZip(lying)))
  })

  test('1001 tiny entries is TOO_MANY_ENTRIES', async () => {
    const files = {}
    for (let i = 0; i < 1001; i++) files[`f${i}.xml`] = 'x'
    const buf = await zipOf(files)
    expect(codeOf(() => checkZip(buf))).toBe('TOO_MANY_ENTRIES')
  })

  test('2 MB of zeros (under the size cap, ratio over 100) is RATIO', async () => {
    const buf = await zipOf({ 'xl/zeros.xml': Buffer.alloc(2 * MB) })
    expect(codeOf(() => checkZip(buf))).toBe('RATIO')
  })

  test('random bytes are NOT_XLSX', () => {
    expect(codeOf(() => checkZip(crypto.randomBytes(4096)))).toBe('NOT_XLSX')
  })

  test('an OLE2 .xls header is NOT_XLSX', () => {
    const xls = Buffer.concat([Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]), Buffer.alloc(1024)])
    expect(codeOf(() => checkZip(xls))).toBe('NOT_XLSX')
  })

  test('a non-buffer is NOT_XLSX', () => {
    expect(codeOf(() => checkZip('PK'))).toBe('NOT_XLSX')
  })

  test('a second EOCD record hidden in the comment is NOT_XLSX', async () => {
    const zip = new JSZip()
    zip.file('a.xml', 'a')
    // JSZip takes the LAST signature from the end; a fake one in the comment would win there.
    const fake = Buffer.alloc(22)
    fake.writeUInt32LE(0x06054b50, 0)
    const buf = await zip.generateAsync({ type: 'nodebuffer', comment: fake.toString('latin1') })
    expect(codeOf(() => checkZip(buf))).toBe('NOT_XLSX')
  })

  test('an EOCD signature anywhere in the comment is NOT_XLSX', async () => {
    const zip = new JSZip()
    zip.file('a.xml', 'a')
    const fake = Buffer.alloc(30) // signature not ending at the buffer end: only the real EOCD is a candidate
    fake.writeUInt32LE(0x06054b50, 0)
    const buf = await zip.generateAsync({ type: 'nodebuffer', comment: fake.toString('latin1') })
    expect(codeOf(() => checkZip(buf))).toBe('NOT_XLSX')
  })

  // A signature formed across the real EOCD's comment-length field (at +20 or
  // +21) is not a candidate for findEocd and is not wholly in the comment, but
  // jszip takes the LAST signature in the buffer and reads a fake directory
  // hidden in a stored entry, pointing at a deflate bomb.
  function straddleArchive (k) {
    const zlib = require('zlib')
    const BOMB = 60 * MB
    const deflated = zlib.deflateRawSync(Buffer.alloc(BOMB), { level: 9 })
    const local = (name, method, comp, raw) => {
      const h = Buffer.alloc(30)
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(method, 8)
      h.writeUInt32LE(comp, 18); h.writeUInt32LE(raw, 22); h.writeUInt16LE(name.length, 26)
      return Buffer.concat([h, Buffer.from(name)])
    }
    const central = (name, method, comp, raw, off) => {
      const h = Buffer.alloc(46)
      h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(method, 10)
      h.writeUInt32LE(comp, 20); h.writeUInt32LE(raw, 24); h.writeUInt16LE(name.length, 28); h.writeUInt32LE(off, 42)
      return Buffer.concat([h, Buffer.from(name)])
    }
    const fakeLocalOff = 30 + 'pad.bin'.length
    const fakeLocal = local('xl/bomb.xml', 8, deflated.length, BOMB)
    const fakeCdOff = fakeLocalOff + fakeLocal.length + deflated.length
    const payload = Buffer.concat([fakeLocal, deflated, central('xl/bomb.xml', 8, deflated.length, BOMB, fakeLocalOff)])
    const realLocal = local('pad.bin', 0, payload.length, payload.length)
    const realCd = central('pad.bin', 0, payload.length, payload.length, 0)
    const eocd = realLocal.length + payload.length + realCd.length
    const E = Buffer.alloc(22)
    E.writeUInt32LE(0x06054b50, 0); E.writeUInt16LE(1, 8); E.writeUInt16LE(1, 10)
    E.writeUInt32LE(realCd.length, 12); E.writeUInt32LE(realLocal.length + payload.length, 16)
    E.writeUInt16LE(k === 20 ? 0x4b50 : 0x5000, 20) // comment length bytes 'P','K' or 0x00,'P'
    const comment = Buffer.alloc(E.readUInt16LE(20))
    const head = k === 20 ? [0x05, 0x06] : [0x4b, 0x05, 0x06]
    head.forEach((b, i) => { comment[i] = b })
    const F = eocd + k // the fake EOCD as jszip sees it; its fields start at comment index k - 18
    comment.writeUInt16LE(1, k - 14); comment.writeUInt16LE(1, k - 12)
    comment.writeUInt32LE(F - fakeCdOff, k - 10); comment.writeUInt32LE(fakeCdOff, k - 6)
    comment.writeUInt16LE(0, k - 2)
    return Buffer.concat([realLocal, payload, realCd, E, comment])
  }

  for (const k of [20, 21]) {
    test(`an EOCD signature straddling the comment length at +${k} is NOT_XLSX (jszip would inflate past the cap)`, async () => {
      const buf = straddleArchive(k)
      const z = await JSZip.loadAsync(buf)
      expect(Object.keys(z.files)).toContain('xl/bomb.xml')
      expect((await z.file('xl/bomb.xml').async('nodebuffer')).length).toBeGreaterThan(CAPS.maxUncompressed)
      expect(codeOf(() => checkZip(buf))).toBe('NOT_XLSX')
    })
  }

  test('a 0xFFFFFFFF size marker is ZIP64', async () => {
    const buf = patchUncompressedSize(await zipOf({ 'a.xml': 'abc' }), 0xFFFFFFFF)
    expect(codeOf(() => checkZip(buf))).toBe('ZIP64')
  })

  test('a ZIP64 end-of-central-directory locator is ZIP64', async () => {
    const buf = await zipOf({ 'a.xml': 'abc' })
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    expect(codeOf(() => checkZip(Buffer.concat([buf.subarray(0, eocd), locator, buf.subarray(eocd)])))).toBe('ZIP64')
  })

  test('an encrypted entry is NOT_XLSX', async () => {
    const out = Buffer.from(await zipOf({ 'a.xml': 'abc' }))
    for (let i = 0; i < out.length - 4; i++) {
      const sig = out.readUInt32LE(i)
      if (sig === 0x04034b50) out.writeUInt16LE(out.readUInt16LE(i + 6) | 1, i + 6)
      if (sig === 0x02014b50) out.writeUInt16LE(out.readUInt16LE(i + 8) | 1, i + 8)
    }
    expect(codeOf(() => checkZip(out))).toBe('NOT_XLSX')
  })
})

describe('workbook guard: checkShape', () => {
  test('ADMITS the parsed engine workbook', async () => {
    const parsed = await readWorkbook(await buildWorkbook({
      survey: [{ type: 'select_one yesno', name: 'ok', label: { en: 'OK?', sw: 'Sawa?' } }],
      choices: { yesno: [{ list_name: 'yesno', name: 'yes', label: { en: 'Yes' } }] },
      settings: { form_id: 'f1' }
    }))
    expect(codeOf(() => checkShape(parsed))).toBe('ADMITTED')
  })

  test('5001 survey rows is TOO_MANY_ROWS', () => {
    const survey = Array.from({ length: 5001 }, (_, i) => ({ type: 'text', name: 'q' + i }))
    expect(codeOf(() => checkShape({ survey, choices: {}, settings: {} }))).toBe('TOO_MANY_ROWS')
  })

  test('5001 choice rows across lists is TOO_MANY_ROWS', () => {
    const rows = Array.from({ length: 2501 }, (_, i) => ({ name: 'c' + i }))
    expect(codeOf(() => checkShape({ survey: [], choices: { a: rows, b: rows }, settings: {} }))).toBe('TOO_MANY_ROWS')
  })

  test('a 10 001 character translated label is CELL_TOO_LONG', () => {
    const survey = [{ type: 'note', name: 'n', label: { en: 'x'.repeat(10001) } }]
    expect(codeOf(() => checkShape({ survey, choices: {}, settings: {} }))).toBe('CELL_TOO_LONG')
  })

  test('a 10 001 character settings value is CELL_TOO_LONG', () => {
    expect(codeOf(() => checkShape({ survey: [], choices: {}, settings: { form_title: 'x'.repeat(10001) } }))).toBe('CELL_TOO_LONG')
  })

  test('exactly 10 000 characters is admitted', () => {
    const survey = [{ type: 'note', name: 'n', label: 'x'.repeat(10000) }]
    expect(codeOf(() => checkShape({ survey, choices: {}, settings: {} }))).toBe('ADMITTED')
  })
})

describe('workbook guard: checkShape on choice-file sheets', () => {
  const sheet = (rows) => ({ columns: ['name', 'label'], rows })
  test('ADMITS a choice-file sheet within the caps', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ name: 's' + i, label: 'x'.repeat(10000) }))
    expect(codeOf(() => checkShape({ survey: [], choices: {}, settings: {}, sheets: { schools: sheet(rows) } }))).toBe('ADMITTED')
  })
  test('5001 rows across choice-file sheets is TOO_MANY_ROWS', () => {
    const rows = Array.from({ length: 2501 }, (_, i) => ({ name: 's' + i }))
    expect(codeOf(() => checkShape({ survey: [], choices: {}, settings: {}, sheets: { a: sheet(rows), b: sheet(rows) } }))).toBe('TOO_MANY_ROWS')
  })
  test('a 10 001 character cell in a choice-file sheet is CELL_TOO_LONG', () => {
    const rows = [{ name: 's1', label: 'x'.repeat(10001) }]
    expect(codeOf(() => checkShape({ survey: [], choices: {}, settings: {}, sheets: { schools: sheet(rows) } }))).toBe('CELL_TOO_LONG')
  })
})
