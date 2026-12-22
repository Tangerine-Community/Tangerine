// Security regression: sanitiseCatalogue:library-title-kept-as-markup
const { sanitiseCatalogue } = require('./catalogue')
const XSS = '<img src=x onerror=alert(1)>'

describe('sanitiseCatalogue markup', () => {
  it('admit: a plain title and description are kept', () => {
    expect(sanitiseCatalogue({ title: 'EGRA Kenya', description: 'Early grade reading' })).toEqual({ title: 'EGRA Kenya', description: 'Early grade reading' })
  })
  it('title markup comes out as plain text', () => {
    expect(sanitiseCatalogue({ title: XSS }).title || '').not.toMatch(/<img/i)
  })
  it('description markup comes out as plain text', () => {
    expect(sanitiseCatalogue({ title: 'ok', description: XSS }).description || '').not.toMatch(/<img/i)
  })
  it('entity-encoded markup is not decoded back into markup', () => {
    const enc = '&lt;img src=x onerror=alert(1)&gt;'
    const out = sanitiseCatalogue({ title: enc, description: enc })
    expect(out.title).not.toMatch(/<img/i)
    expect(out.description).not.toMatch(/<img/i)
  })
  it('admit: a multi-language title keeps its t-lang blocks', () => {
    expect(sanitiseCatalogue({ title: '<t-lang en>Reading</t-lang><t-lang sw onclick="x()">Kusoma<img src=x></t-lang>' }).title)
      .toBe('<t-lang en>Reading</t-lang><t-lang sw>Kusoma</t-lang>')
  })
  it('admit: a title keeps the formatting cleanTitleHtml keeps, without attributes', () => {
    expect(sanitiseCatalogue({ title: '<t-lang en><b>Read</b> <span style="color:red" onclick="x()">now</span><br></t-lang>' }).title)
      .toBe('<t-lang en><b>Read</b> <span>now</span><br></t-lang>')
    expect(sanitiseCatalogue({ title: '<strong>EGRA</strong> <font color="red">K</font>' }).title)
      .toBe('<strong>EGRA</strong> K')
  })
})
