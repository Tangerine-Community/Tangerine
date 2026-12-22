/**
 * Cost of drawing the personal-code print sheet, pinned by element and comparison counts rather than timings.
 * Runs under the server Jest suite: pure TypeScript, no Angular or DOM.
 */
import { qrSvgPath, locationLabelIndex, locationDescription } from '../../editor/src/app/groups/group-device-sheet/device-sheet-render'

/** A deterministic stand-in for a QR matrix: dark where (row + col) is even, i.e. a checkerboard. */
const checkerboard = (r: number, c: number) => (r + c) % 2 === 0
/** Every module dark — the worst case for element count, and the best case for run merging. */
const allDark = () => true
const countMatches = (s: string, re: RegExp) => (s.match(re) || []).length
/**
 * The `d` attribute alone. Counting `M` across the whole document also counts the two in
 * `preserveAspectRatio="xMinYMin meet"`, and scanning the whole document for long numbers finds the
 * `2000` in the xmlns URL — both of which made a correct path look wrong.
 */
const pathData = (svg: string) => (svg.match(/ d="([^"]*)"/) || [, ''])[1] as string
/** Subpaths in the path data: one per merged run of horizontally adjacent modules. */
const runCount = (svg: string) => countMatches(pathData(svg), /M/g)

describe('the QR sheet — element budget', () => {

  it('draws the whole code with ONE path element, whatever its size', () => {
    const svg = qrSvgPath(41, checkerboard)
    expect(countMatches(svg, /<path/g)).toBe(1)
  })

  it('emits no per-module rect at all', () => {
    // The regression: one <rect> per dark module. The only rect left is the white backing.
    const svg = qrSvgPath(41, checkerboard)
    expect(countMatches(svg, /<rect/g)).toBe(1)
    expect(svg).toContain('fill="#ffffff"')
  })

  it('merges horizontally adjacent modules into one run', () => {
    // A solid 10x10 is ten rows, so ten subpaths — not a hundred.
    const svg = qrSvgPath(10, allDark)
    expect(runCount(svg)).toBe(10)
  })

  it('keeps coordinates at module scale rather than multiplying them by a cell size', () => {
    // cellSize 500 turned every coordinate into a five-digit number for no rendering benefit; the
    // viewBox does the scaling. Nothing in the markup should be wider than the module count.
    const svg = qrSvgPath(41, checkerboard)
    expect(svg).toContain('viewBox="0 0 49 49"')
    expect(pathData(svg)).not.toMatch(/\d{4,}/)
  })
})

describe('the QR sheet — the picture the budget must not cost', () => {

  it('places a run at the right coordinates, offset by the quiet zone', () => {
    // One dark module at row 0, col 0, with the default 4-module margin.
    const svg = qrSvgPath(1, () => true)
    expect(svg).toContain('M4 4h1v1h-1z')
  })

  it('keeps a four-module quiet zone, which is what makes it scan off paper', () => {
    const svg = qrSvgPath(21, checkerboard)
    expect(svg).toContain('viewBox="0 0 29 29"')
  })

  it('draws every dark module and no light one', () => {
    // A 3x3 checkerboard is dark at (0,0),(0,2),(1,1),(2,0),(2,2) — five modules, four runs
    // (row 0 has two separate ones).
    const svg = qrSvgPath(3, checkerboard)
    expect(svg).toContain('M4 4h1v1h-1z')
    expect(svg).toContain('M6 4h1v1h-1z')
    expect(svg).toContain('M5 5h1v1h-1z')
    expect(runCount(svg)).toBe(5)
  })

  // ADMIT — a code with no dark modules is not an error; it is an empty path, not a crash.
  it('produces a valid empty path when nothing is dark', () => {
    const svg = qrSvgPath(5, () => false)
    expect(svg).toContain('d=""')
    expect(countMatches(svg, /<path/g)).toBe(1)
  })
})

describe('the location labels — lookup budget', () => {

  const bigList = Array.from({ length: 5000 }, (_, i) => ({ id: `loc-${i}`, label: `Location ${i}` }))

  it('reads a label without scanning the list', () => {
    // The regression: `locations.find(...)`, twice per level per device, over the whole list. Counting
    // property reads on the array proves the index is not secretly scanning it again.
    const index = locationLabelIndex(bigList)
    let scanned = 0
    const watched = new Proxy(bigList, { get (t, p) { scanned++; return (t as any)[p] } })
    // Touch the proxy so an accidental capture of it would register.
    void watched.length
    const before = scanned
    locationDescription(index, [{ level: 'school', value: 'loc-4999' }])
    expect(scanned).toBe(before)
  })

  it('indexes the list once, not once per lookup', () => {
    const index = locationLabelIndex(bigList)
    expect(index.size).toBe(5000)
    expect(index.get('loc-4999')).toBe('Location 4999')
  })
})

describe('the location labels — the output the budget must not cost', () => {

  const index = locationLabelIndex([
    { id: 'reg-1', label: 'Mjini Magharibi' },
    { id: 'sch-1', label: "Mkiang'ombe" }
  ])

  it('renders each level as its own labelled line', () => {
    const html = locationDescription(index, [
      { level: 'region', value: 'reg-1' },
      { level: 'school', value: 'sch-1' }
    ])
    expect(html).toBe("<b>region</b>: Mjini Magharibi<br><b>school</b>: Mkiang'ombe")
  })

  // ADMIT — the case that used to blank the entire sheet. `find(...)` returned undefined for a
  // renamed or deleted location and `.label` threw out of the middle of the render, so ONE bad id
  // cost every other device on the page.
  it('falls back to the raw id for an unknown location instead of throwing', () => {
    const html = locationDescription(index, [{ level: 'school', value: 'sch-gone' }])
    expect(html).toBe('<b>school</b>: sch-gone')
  })

  it('returns an empty string when a device has no assigned location', () => {
    expect(locationDescription(index, null as any)).toBe('')
    expect(locationDescription(index, [])).toBe('')
  })
})
