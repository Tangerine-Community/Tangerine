/**
 * The one writer of a group's forms.json: 2-space indent, no trailing newline, byte-identical when unchanged.
 * Synchronous on purpose (no interleaving read-modify-write); writes via temp file plus rename.
 */
const fs = require('fs')
const path = require('path')

const formsListText = (forms) => JSON.stringify(forms, null, 2)

function writeFormsList (formsPath, forms) {
  if (!Array.isArray(forms)) throw new Error('forms.json must be an array of form entries')
  const tmp = path.join(path.dirname(formsPath), `.forms.json.${process.pid}.tmp`)
  fs.writeFileSync(tmp, formsListText(forms))
  fs.renameSync(tmp, formsPath)
}

/** `change(forms)` returns the new list, or undefined for no change. Returns whether it wrote. */
function mutateFormsList (formsPath, change) {
  const next = change(JSON.parse(fs.readFileSync(formsPath, 'utf8')))
  if (next === undefined) return false
  writeFormsList(formsPath, next)
  return true
}

module.exports = { formsListText, writeFormsList, mutateFormsList }
