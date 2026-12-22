/**
 * The behaviour form the class module copies into every new group is the English one.
 */
const fs = require('fs')
const path = require('path')

const html = fs.readFileSync(path.join(__dirname, 'form-internal-behaviour/form.html'), 'utf8')

describe('class module behaviour form', () => {
  it('is in English', () => {
    expect(html).toMatch(/title="Internal\/External Behaviors"/)
    expect(html).toMatch(/<option value="0">Never<\/option>/)
    expect(html).not.toMatch(/Nunca|Comportamientos/)
  })

  it('keeps the twelve scored questions', () => {
    const names = html.match(/name="comp_(int|ext)_q[1-6]"/g)
    expect(new Set(names).size).toBe(12)
  })
})
