/**
 * The default content set every new group starts from: its forms, locations, About page, and its place as the only listed set.
 * Reads the files in content-sets/ directly.
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '../../../../content-sets')
const client = path.join(root, 'default/client')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))

describe('default content set', () => {
  it('is the only content set listed', () => {
    expect(readJson(path.join(root, 'content-sets.json')).map(set => set.id)).toEqual(['default'])
    expect(readJson(path.join(root, 'content-sets-example.json')).map(set => set.id)).toEqual(['default'])
  })

  it('ships Example EGRA and Example EGMA as listed forms whose form id matches their entry', () => {
    const forms = readJson(path.join(client, 'forms.json'))
    for (const [id, title] of [['example-egra', 'Example EGRA'], ['example-egma', 'Example EGMA']]) {
      const entry = forms.find(form => form.id === id)
      expect(entry).toMatchObject({ title, src: `./assets/${id}/form.html` })
      expect(entry.listed).not.toBe(false)
      const html = fs.readFileSync(path.join(client, id, 'form.html'), 'utf8')
      expect(html).toMatch(new RegExp(`<tangy-form id="${id}"`))
      expect(html).not.toMatch(/<!--/)
    }
  })

  it('starts with User Profile and Reporting Dashboard, then the two examples, About last', () => {
    const forms = readJson(path.join(client, 'forms.json'))
    expect(forms.map(form => form.id)).toEqual(['user-profile', 'reports', 'example-egra', 'example-egma', 'about'])
    for (const form of forms) expect(form.title).toBeTruthy()
  })

  it('archives About and the Reporting Dashboard, both unlisted', () => {
    const forms = readJson(path.join(client, 'forms.json'))
    expect(forms.find(form => form.id === 'about')).toMatchObject({ title: 'About', archived: true, listed: false })
    const reports = forms.find(form => form.id === 'reports')
    expect(reports).toMatchObject({ title: 'Reporting Dashboard', src: './assets/reports/form.html', archived: true, listed: false })
  })

  it('gives the Reporting Dashboard form the same title as its forms.json entry', () => {
    const html = fs.readFileSync(path.join(client, 'reports/form.html'), 'utf8')
    expect(html).toMatch(/<tangy-form id="reports" title="Reporting Dashboard"/)
  })

  it('has a form folder for every forms.json entry', () => {
    for (const form of readJson(path.join(client, 'forms.json'))) {
      expect(fs.existsSync(path.join(client, form.src.replace('./assets/', '')))).toBe(true)
    }
  })

  it('lists two districts with two schools each', () => {
    const list = readJson(path.join(client, 'location-list.json'))
    expect(list.locationsLevels).toEqual(['district', 'school'])
    const districts = Object.values(list.locations)
    expect(districts.map(d => d.label)).toEqual(['District 1', 'District 2'])
    for (const district of districts) expect(Object.keys(district.children)).toHaveLength(2)
  })

  it('keeps the About history and adds the trademark paragraph', () => {
    const about = fs.readFileSync(path.join(client, 'about/form.html'), 'utf8')
    expect(about).toMatch(/Tangerine is open source software designed for Android mobile devices/)
    expect(about).toMatch(/RTI has granted Tangerine Central exclusive rights to the use of Tangerine's registered trademark/)
  })
})
