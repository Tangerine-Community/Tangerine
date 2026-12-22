#!/usr/bin/env node
/**
 * Convert a Grade -> Subject class-curriculum-list into Grade -> Group -> Subject, one group per subject.
 * Grade ids, subject ids and formIds are kept. A list with groups is returned unchanged.
 * CLI: node curriculum-list-to-groups.js <list.json> writes a .bak-<date> copy, then rewrites the file.
 */
const fs = require('fs')

/**
 * @param {object} list parsed class-curriculum-list.json
 * @returns {object} a new list with levels Grade, Group, Subject
 */
function toGroupedList (list) {
  if ((list.locationsLevels || [])[1] === 'Group') return list
  const out = JSON.parse(JSON.stringify(list))
  out.locationsLevels = ['Grade', 'Group', 'Subject']
  for (const grade of Object.values(out.locations || {})) {
    const groups = {}
    for (const subject of Object.values(grade.children || {})) {
      const groupId = `${grade.id}-${subject.id}`
      const formId = subject.formId || (subject.data && subject.data.formId) || ''
      groups[groupId] = {
        id: groupId,
        label: subject.label,
        level: 'Group',
        parent: grade.id,
        children: {
          [subject.id]: Object.assign({}, subject, { level: 'Subject', parent: groupId, children: {}, formId })
        }
      }
    }
    grade.children = groups
  }
  return out
}

if (require.main === module) {
  const file = process.argv[2]
  if (!file) {
    console.error('Usage: node curriculum-list-to-groups.js <class-curriculum-list.json>')
    process.exit(1)
  }
  const list = JSON.parse(fs.readFileSync(file, 'utf8'))
  if ((list.locationsLevels || [])[1] === 'Group') {
    console.log('List has groups; nothing to do.')
    process.exit(0)
  }
  const backup = `${file}.bak-${new Date().toISOString().slice(0, 10)}`
  fs.copyFileSync(file, backup)
  fs.writeFileSync(file, JSON.stringify(toGroupedList(list), null, 2) + '\n')
  console.log(`Converted. Backup: ${backup}`)
}

module.exports = { toGroupedList }
