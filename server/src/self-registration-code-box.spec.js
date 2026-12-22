/**
 * Checks the self-registration code step template: with "I don't have a code" on, the code box
 * and the Scan QR button stay on screen but are disabled and greyed out.
 */
const fs = require('fs')
const path = require('path')

const HTML = path.join(__dirname, '..', '..', 'client', 'src', 'app', 'core', 'auth',
  'self-registration', 'self-registration.component.html')

/**
 * Returns the opening tag that contains the marker.
 * @param {string} html template source
 * @param {string} marker text inside the tag
 * @returns {string} the tag, or '' when absent
 */
function tagWith(html, marker) {
  const at = html.indexOf(marker)
  if (at < 0) return ''
  return html.slice(html.lastIndexOf('<', at), html.indexOf('>', at) + 1)
}

describe('self-registration code box', () => {
  const html = fs.readFileSync(HTML, 'utf8')

  it('the code row greys out, not hides, when the switch is on', () => {
    const row = tagWith(html, 'class="code-row"')
    expect(row).toContain('[class.disabled]="noCodeOn"')
    expect(row).not.toMatch(/\*ngIf/)
  })

  it('the code input is disabled, not hidden, when the switch is on', () => {
    const input = tagWith(html, 'class="entry-code-input"')
    expect(input).toContain('[disabled]="noCodeOn"')
    expect(input).not.toMatch(/\*ngIf/)
  })

  it('the Scan QR button is disabled, not hidden, when the switch is on', () => {
    const button = tagWith(html, 'class="scan-button"')
    expect(button).toContain('[disabled]="noCodeOn"')
    expect(button).not.toMatch(/\*ngIf/)
  })

  it('the code row has a disabled style', () => {
    const css = fs.readFileSync(HTML.replace(/\.html$/, '.css'), 'utf8')
    expect(css).toMatch(/\.code-row\.disabled\s*\{[^}]*opacity/)
  })
})
