/**
 * Two view texts count as the same when they parse to the same program. Admit cases first.
 */
const { sameCode, sameViews } = require('./same-view-code.js')

const base = `function(doc) {
  if (doc.form && doc.form.id) {
    return emit(doc.form.id, "a b")
  }
}`

describe('sameCode', () => {
  it.each([
    ['the identical text', base],
    ['other line breaks, indentation and semicolons', `function (doc) {\r\n    if (doc.form && doc.form.id) {\r\n        return emit(doc.form.id, "a b");\r\n    }\r\n};`],
    ['other quotes and a comment', `function(doc) { /* note */ if (doc.form && doc.form.id) { return emit(doc.form.id, 'a b') } } // end`]
  ])('accepts %s', (label, other) => {
    expect(sameCode(base, other)).toBe(true)
  })

  it.each([
    ['a changed string', base.replace('a b', 'ab')],
    ['a changed field', base.replace('return emit(doc.form.id', 'return emit(doc._id')],
    ['a changed operator', base.replace('&&', '||')],
    ['a line break that changes the meaning', base.replace('return emit', 'return\nemit')],
    ['text that does not parse', base + '}'],
    ['a missing function', undefined]
  ])('refuses %s', (label, other) => {
    expect(sameCode(base, other)).toBe(false)
  })

  it('refuses a changed regular expression and a changed unary operator', () => {
    expect(sameCode('function(d) { return /a b/.test(d) }', 'function(d) { return /ab/.test(d) }')).toBe(false)
    expect(sameCode('function(d) { return !d }', 'function(d) { return -d }')).toBe(false)
  })
})

describe('sameViews', () => {
  it('compares map and reduce of every view', () => {
    expect(sameViews({ v: { map: base, reduce: '_count' } }, { v: { map: base + ';', reduce: '_count' } })).toBe(true)
    expect(sameViews({ v: { map: base } }, { v: { map: base, reduce: '_count' } })).toBe(false)
    expect(sameViews({ v: { map: base, reduce: '_sum' } }, { v: { map: base, reduce: '_count' } })).toBe(false)
  })

  it('refuses a missing, extra or renamed view', () => {
    expect(sameViews(undefined, { v: { map: base } })).toBe(false)
    expect(sameViews({ v: { map: base }, w: { map: base } }, { v: { map: base } })).toBe(false)
    expect(sameViews({ w: { map: base } }, { v: { map: base } })).toBe(false)
  })
})
