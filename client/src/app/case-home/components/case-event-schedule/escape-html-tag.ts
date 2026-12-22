/**
 * Template tag for the case schedule rows: literal markup stays HTML, every interpolated value is
 * escaped because synced documents can carry arbitrary text.
 */
const ESCAPES: { [c: string]: string } = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtmlTag(strings: TemplateStringsArray, ...values: any[]): string {
  let out = strings[0]
  values.forEach((value, i) => {
    out += String(value).replace(/[&<>"']/g, c => ESCAPES[c]) + strings[i + 1]
  })
  return out
}
