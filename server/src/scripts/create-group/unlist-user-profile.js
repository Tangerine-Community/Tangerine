// `user-profile` is always `listed: false` (opened by its own route); create-group re-asserts the flag
// here because a content set's forms.json is copied verbatim.
const fs = require('fs-extra')
const { writeFormsList } = require('../../forms/forms-list.js')

/** Mutates `forms`; returns whether anything changed. */
function unlistUserProfile (forms) {
  let changed = false
  for (const form of forms) {
    if (form.id === 'user-profile' && form.listed !== false) {
      form.listed = false
      changed = true
    }
  }
  return changed
}

/** The same on a forms.json file. A missing or unreadable file is left alone. */
async function unlistUserProfileIn (formsPath) {
  if (!await fs.pathExists(formsPath)) return false
  const forms = await fs.readJson(formsPath)
  if (!Array.isArray(forms) || !unlistUserProfile(forms)) return false
  writeFormsList(formsPath, forms)
  return true
}

module.exports = { unlistUserProfile, unlistUserProfileIn }
