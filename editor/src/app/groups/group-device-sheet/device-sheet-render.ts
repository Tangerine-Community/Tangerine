/**
 * Per-device rendering for the print sheet: the QR as a single SVG path (not one rect per module),
 * and a location label index (built once, not scanned per lookup).
 */

/** A `{level, value}` element of a device's assignedLocation. */
export interface AssignedLocationValue {
  level: string
  value: string
}

/**
 * One `<path>` covering every dark module.
 *
 * @param moduleCount the QR's width in modules (`qr.getModuleCount()`)
 * @param isDark      `(row, col) => boolean` (`qr.isDark`, bound to the qr instance)
 * @param margin      quiet zone in modules; 4 is the QR spec minimum for printed scanning
 */
export function qrSvgPath (moduleCount: number, isDark: (row: number, col: number) => boolean, margin = 4): string {
  const size = moduleCount + margin * 2
  let d = ''
  for (let r = 0; r < moduleCount; r++) {
    let runStart = -1
    for (let c = 0; c <= moduleCount; c++) {
      // `c === moduleCount` is the sentinel that closes a run ending at the right edge.
      const dark = c < moduleCount && isDark(r, c)
      if (dark && runStart < 0) { runStart = c }
      if (!dark && runStart >= 0) {
        d += `M${runStart + margin} ${r + margin}h${c - runStart}v1h-${c - runStart}z`
        runStart = -1
      }
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" ' +
    'preserveAspectRatio="xMinYMin meet" shape-rendering="crispEdges">' +
    '<rect width="100%" height="100%" fill="#ffffff"/>' +
    '<path fill="#000000" d="' + d + '"/>' +
    '</svg>'
}

/** id → label, built once per screen instead of scanned once per lookup. */
export function locationLabelIndex (locations: Array<{ id: string, label: string }>): Map<string, string> {
  const index = new Map<string, string>()
  for (const node of locations || []) {
    if (node && node.id) { index.set(node.id, node.label) }
  }
  return index
}

/**
 * The `<b>level</b>: Label` lines under a device's code.
 *
 * An id that is not on the list falls back to the id itself, so one unknown location cannot blank the sheet.
 */
export function locationDescription (index: Map<string, string>, values: AssignedLocationValue[]): string {
  if (!Array.isArray(values)) { return '' }
  return values
    .map(v => `<b>${v.level}</b>: ${index.get(v.value) || v.value}`)
    .join('<br>')
}
