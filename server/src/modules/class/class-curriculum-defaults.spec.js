const fs = require('fs')
const path = require('path')
const { readGroups } = require('../roster/services/curriculum-groups')

const read = file => JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8'))
const list = read('locations/class-curriculum-list.json')

describe('the class module default curriculum list', () => {
  test('is Grade -> Group -> Subject and the roster reads it with no problems', () => {
    expect(list.locationsLevels).toEqual(['Grade', 'Group', 'Subject'])
    const { grades, problems } = readGroups(list)
    expect(problems).toEqual([])
    expect(grades.map(g => g.id)).toEqual(['grade1'])
    expect(grades[0].groups.map(g => [g.label, g.formIds.length]).sort()).toEqual([['Language', 1], ['Mathematics', 1]])
  })

  const formIds = readGroups(list).grades.flatMap(g => g.groups.flatMap(group => group.formIds))

  test.each(['forms-sp1.json', 'forms-sp2.json'])('every subject form is registered in %s', (file) => {
    const ids = read(file).map(entry => entry.id)
    expect(formIds.filter(id => !ids.includes(id))).toEqual([])
  })

  test('every subject form ships with the module, under its own id', () => {
    for (const formId of formIds) {
      const html = fs.readFileSync(path.join(__dirname, formId, 'form.html'), 'utf8')
      expect(html).toContain(`<tangy-form id="${formId}"`)
    }
  })
})
