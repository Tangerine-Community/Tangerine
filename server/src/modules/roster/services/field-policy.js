/**
 * The core / annex field split.
 *
 * Taken from the group's own templates, never a list in code: core is every input on `student-registration`, annex every input on `student-annex`.
 * A column that is an input on neither is ignored and reported as `FIELD_NOT_IN_POLICY`.
 */

/**
 * Inputs the importers write themselves, so a file column may never name them: `location` (from the school code)
 * and `classId` (from the class import); taken from a file they would move or enrol a child behind the owning importer.
 */
const IMPORTER_WRITTEN_INPUTS = ['location', 'classId']

/**
 * `school` is a PLACEMENT key: it places the record through `location` whether or not the form also
 * collects it as an input, so it is always accepted onto the core.
 */
const PLACEMENT_KEYS = ['school']

function templateInputNames (template) {
  if (!template || !Array.isArray(template.items)) return []
  return template.items.flatMap(item => (item.inputs || []).map(input => input && input.name))
    .filter(name => typeof name === 'string' && name !== '')
}

/** The split, from the stored templates. `annexTemplate` is null when the group keeps no contact form. */
function templateFieldPolicy (coreTemplate, annexTemplate) {
  const writable = name => !IMPORTER_WRITTEN_INPUTS.includes(name) && !STRUCTURAL_KEYS.includes(name) &&
    !IMPORT_OWNED_KEYS.includes(name)
  const core = [...new Set([...templateInputNames(coreTemplate).filter(writable), ...PLACEMENT_KEYS])]
  const annex = [...new Set(templateInputNames(annexTemplate).filter(writable))]
  return { core, annex }
}

/**
 * Where a class's values go on a `class-registration` form: candidate input names in preference order, none required.
 * The writer fills the first candidate the stored template declares; values with no home are not shown or reported (they are stamped on the document).
 * The school is not here: it arrives through `tangy-location` and `doc.location`. Overridable per group as `rosterClassFieldPolicy`.
 */
const DEFAULT_CLASS_FIELD_POLICY = {
  className: ['class_name'],
  // `section` is the stock spelling; `stream` is what the word means in most deployments.
  stream: ['section', 'stream'],
  grade: ['grade'],
  gradeNumber: ['grade_number'],
  year: ['school_year', 'year'],
  term: ['term', 'semester'],
  schoolLabel: ['school_names', 'school_name'],
  schoolCode: ['school_code']
}

/** Read a group's class field policy, falling back to the default. Unknown or malformed keys are ignored. */
function readClassFieldPolicy (groupDoc) {
  const configured = groupDoc && groupDoc.rosterClassFieldPolicy
  if (!configured) return { policy: DEFAULT_CLASS_FIELD_POLICY, isDefault: true }
  const policy = {}
  for (const [value, candidates] of Object.entries(DEFAULT_CLASS_FIELD_POLICY)) {
    const override = configured[value]
    policy[value] = Array.isArray(override)
      ? override.filter(name => typeof name === 'string' && name !== '')
      : candidates
  }
  return { policy, isDefault: false }
}

/**
 * Row keys that are structure, not data: they address the row, so they are neither core nor annex and are never reported as `FIELD_NOT_IN_POLICY`.
 */
const STRUCTURAL_KEYS = [
  'sourcedId', 'status', 'type', 'parentSourcedId', 'metadata', 'identifier',
  // Checked against the school the code resolved to, then dropped -- see `schoolNameDisagrees`.
  'schoolName',
  '_sourceSheet', '_sourceLine'
]

/**
 * Row keys the import owns: real data written to the document itself, not a form input, so neither core/annex nor structural.
 * Not overridable per group. `startingGroup` is the curriculum Group node a child starts in, stored as `rosterStartingGroup`; blank means every group her stream names.
 */
const IMPORT_OWNED_KEYS = ['startingGroup']

/**
 * Fields declared in both lists: core wins for splitting, but the overlap is reported rather than silently resolved.
 */
function policyConflicts (policy) {
  const annex = new Set(policy.annex)
  return policy.core.filter(field => annex.has(field)).sort()
}

/**
 * Split one canonical row into core, annex, import-owned and not-in-policy values.
 * Empty values are dropped so a partial file never erases a correct value; `owned` is matched before the policy lists so a configured `core` cannot capture it.
 *
 * @returns {{core: object, annex: object, owned: object, notInPolicy: string[]}}
 */
function splitRow (row = {}, policy = { core: [], annex: [] }) {
  const core = {}
  const annex = {}
  const owned = {}
  const notInPolicy = []

  const coreFields = new Set(policy.core)
  const annexFields = new Set(policy.annex)

  for (const [key, value] of Object.entries(row)) {
    if (STRUCTURAL_KEYS.includes(key)) continue
    if (value === undefined || value === null || value === '') continue
    if (IMPORT_OWNED_KEYS.includes(key)) owned[key] = value
    else if (coreFields.has(key)) core[key] = value
    else if (annexFields.has(key)) annex[key] = value
    else notInPolicy.push(key)
  }

  return { core, annex, owned, notInPolicy: notInPolicy.sort() }
}

module.exports = {
  IMPORTER_WRITTEN_INPUTS,
  DEFAULT_CLASS_FIELD_POLICY,
  STRUCTURAL_KEYS,
  IMPORT_OWNED_KEYS,
  templateFieldPolicy,
  readClassFieldPolicy,
  policyConflicts,
  splitRow
}
