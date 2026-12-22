/**
 * A person's list of schools on her `user-profile`: the repeating `assigned_schools` group, stored flat
 * (`assigned_schools.N` plus `assigned_schools.N.school`). Each row value is a root-first `[{level, value, label}]`
 * path that includes the School level, as the Coach observation forms read it.
 */
const SCHOOL_LIST_GROUP = 'assigned_schools'
const ROW_SCHOOL = new RegExp(`^${SCHOOL_LIST_GROUP}\\.(\\d+)\\.school$`)

/** Whether a form declares the group. `inputNames` is an array or a Set of the template's input names. */
function hasSchoolList (inputNames) {
  return typeof inputNames.has === 'function' ? inputNames.has(SCHOOL_LIST_GROUP) : inputNames.includes(SCHOOL_LIST_GROUP)
}

/**
 * Replace the profile's school rows with one row per path, in order. Rows are replaced, never merged.
 *
 * A profile saved before its form had the group gets it from `template`, in the item of the same id or the first.
 * @returns {object|null} the doc, or null when neither the doc nor the template has the group
 */
function withSchoolList (doc, paths, template) {
  const holdsGroup = i => (i.inputs || []).some(n => n.name === SCHOOL_LIST_GROUP)
  let item = (doc.items || []).find(holdsGroup)
  const templateItem = !item && template && (template.items || []).find(holdsGroup)
  if (templateItem) {
    item = (doc.items || []).find(i => i.id === templateItem.id) || (doc.items || [])[0]
    if (item) {
      const groupInputs = templateItem.inputs.filter(n => n.name === SCHOOL_LIST_GROUP || ROW_SCHOOL.test(n.name))
      item.inputs = [...(item.inputs || []), ...JSON.parse(JSON.stringify(groupInputs))]
    }
  }
  if (!item) return null
  const childTemplate = item.inputs.find(n => ROW_SCHOOL.test(n.name)) || { tagName: 'TANGY-LOCATION' }
  const kept = item.inputs.filter(n => !n.name.startsWith(`${SCHOOL_LIST_GROUP}.`))
  const at = kept.findIndex(n => n.name === SCHOOL_LIST_GROUP)
  kept[at] = Object.assign({}, kept[at], { value: paths.map((_, i) => `${SCHOOL_LIST_GROUP}.${i}`) })
  const rows = paths.flatMap((path, i) => [
    { tagName: 'TANGY-INPUT-GROUP', name: `${SCHOOL_LIST_GROUP}.${i}`, value: [], label: '', disabled: false, invalid: false, incomplete: false, hidden: false },
    Object.assign({}, childTemplate, { name: `${SCHOOL_LIST_GROUP}.${i}.school`, value: path, invalid: false })
  ])
  kept.splice(at + 1, 0, ...rows)
  item.inputs = kept
  doc.tangerineModifiedOn = doc.lastModified = Date.now()
  return doc
}

/** The paths on the profile's school rows, in row order; [] when there are none. */
function schoolListOf (doc) {
  return (doc.items || [])
    .flatMap(item => item.inputs || [])
    .map(input => ({ input, match: ROW_SCHOOL.exec(input.name) }))
    .filter(({ match, input }) => match && Array.isArray(input.value))
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .map(({ input }) => input.value)
}

module.exports = { SCHOOL_LIST_GROUP, hasSchoolList, withSchoolList, schoolListOf }
