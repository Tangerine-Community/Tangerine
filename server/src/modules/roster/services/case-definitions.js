/**
 * Reads a group's case definitions from `/tangerine/client/content/groups/<group>/case-definitions.json`.
 * The reconciler takes a loader, not the filesystem. Returns `[]` when the file is absent
 * ("nothing declares access"), and the reconciler fails closed on it.
 */

const fs = require('fs-extra')
const path = require('path')

const { GROUPS_DIR } = require('./location-store')

const CASE_DEFINITIONS_FILE = 'case-definitions.json'

function caseDefinitionsPath (groupId) {
  if (typeof groupId !== 'string' || groupId === '') {
    throw new Error(`roster: a group id is required, received ${JSON.stringify(groupId)}`)
  }
  return path.join(GROUPS_DIR, groupId, CASE_DEFINITIONS_FILE)
}

/** @returns {Promise<object[]>} */
async function loadCaseDefinitions (groupId) {
  const file = caseDefinitionsPath(groupId)
  if (!await fs.pathExists(file)) return []
  const parsed = await fs.readJson(file)
  // Tolerate both shapes: the file is an array today, but a wrapper object is the kind of thing a later
  // content revision does, and silently returning `[]` for it would fail closed on every student.
  if (Array.isArray(parsed)) return parsed
  if (parsed && Array.isArray(parsed.caseDefinitions)) return parsed.caseDefinitions
  return []
}

module.exports = { CASE_DEFINITIONS_FILE, caseDefinitionsPath, loadCaseDefinitions }
