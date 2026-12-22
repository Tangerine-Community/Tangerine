/**
 * tangy-log JSON.stringifies objects, so an Error printed `{}`; loading log-errors.js makes every level print message and stack.
 */
require('./log-errors.js')
const { log } = require('tangy-log')

function captured (fn) {
  const lines = []
  const spy = jest.spyOn(console, 'log').mockImplementation(line => lines.push(String(line)))
  try { fn() } finally { spy.mockRestore() }
  return lines.join('\n')
}

describe('log-errors', () => {
  it('log.error(error) prints the message and stack, not {}', () => {
    const out = captured(() => log.error(new TypeError("Cannot read properties of undefined (reading 'includes')")))
    expect(out).toContain("TypeError: Cannot read properties of undefined (reading 'includes')")
    expect(out).toMatch(/log-errors\.spec\.js/)
    expect(out).not.toMatch(/ \{\}$/)
  })
  it('applies to warn and info too', () => {
    expect(captured(() => log.warn(new Error('warn-boom')))).toContain('Error: warn-boom')
    expect(captured(() => log.info(new Error('info-boom')))).toContain('Error: info-boom')
  })
  it('still names the caller, not log-errors.js', () => {
    expect(captured(() => log.info('where'))).toMatch(/log-errors\.spec\.js:\d+:\d+ where/)
  })
  it('is loaded by the server at startup', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'express-app.js'), 'utf8')
    expect(src).toMatch(/require\('\.\/util\/log-errors\.js'\)/)
  })
  it('leaves strings and plain objects as before', () => {
    expect(captured(() => log.error('plain text'))).toContain(' plain text')
    expect(captured(() => log.error({ a: 1 }))).toContain('{"a":1}')
  })
})
