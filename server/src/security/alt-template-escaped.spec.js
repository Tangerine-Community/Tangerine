/**
 * Run-5 #4 (tablet) and #5 (editor Data > Uploads): a form's alternative template is admin-written markup that
 * render() evals into innerHTML with the response in scope. The response was written by a device or an
 * upload-token holder, so the template must see an HTML-escaped copy of it, as the search results do.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', '..')
const { fillAltTemplate } = require(path.join(ROOT, 'shared', 'html', 'fill-alt-template.js'))

// Stands in for TangyFormResponseModel: the template reads values through it.
class FakeModel {
  constructor (doc) { Object.assign(this, doc) }
  get (name) { return this.items[0].inputs.find(input => input.name === name).value }
}

const ATTACK = '<img src=x onerror=alert(1)>'
const doc = () => ({ _id: 'r1', form: { id: 'f1' }, items: [{ inputs: [{ name: 'note', value: ATTACK }, { name: 'age', value: 9 }] }] })
const component = () => ({ response: doc(), container: { nativeElement: { innerHTML: '' } }, label: 'Visit' })
const fill = (markup, c = component()) => { fillAltTemplate(c, markup, c.response, FakeModel); return c }

describe('fillAltTemplate', () => {
  it('a device-written value reaches the page as text, through formResponse, response and this.response', () => {
    const c = fill('<p>${formResponse.get("note")}</p><p>${response.get("note")}</p><p>${this.response.items[0].inputs[0].value}</p>')
    const html = c.container.nativeElement.innerHTML
    expect(html).not.toContain('<img')
    expect(html).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>'.repeat(3))
  })

  it('admit case: the template markup itself, numbers and other component members still render', () => {
    const c = fill('<h2 class="t">${this.label}</h2><b>${formResponse.get("age") + 1}</b>')
    expect(c.container.nativeElement.innerHTML).toBe('<h2 class="t">Visit</h2><b>10</b>')
  })

  it('leaves the response the component holds unescaped (only the template sees the copy)', () => {
    const c = fill('${formResponse.get("note")}')
    expect(c.response.items[0].inputs[0].value).toBe(ATTACK)
  })
})

describe('both players render alternative templates through fillAltTemplate', () => {
  const players = ['client', 'editor'].map(app =>
    path.join(ROOT, app, 'src', 'app', 'tangy-forms', 'tangy-forms-player', 'tangy-forms-player.component.ts'))
  it.each(players)('%s', file => {
    const source = fs.readFileSync(file, 'utf8')
    expect(source).toMatch(/fillAltTemplate\(this, templateMarkup, /)
    expect(source).not.toMatch(/eval\(/)
  })
})
