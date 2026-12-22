/**
 * Form sync settings that leak records, named in the teacher import preview so the operator sees them
 * before giving people schools to sync by (design §4c). Pure; the route reads forms.json and passes it in.
 */
const PROFILE_FORM_ID = 'user-profile'

/**
 * @param {Array} formsInfo - the group's forms.json entries (whole objects)
 * @returns {Array<{code: string, value: string, message: string}>}
 */
function formsSyncWarnings (formsInfo) {
  const forms = (Array.isArray(formsInfo) ? formsInfo : []).filter(form => form && form.id)
  const settings = form => form.couchdbSyncSettings || {}
  const warnings = []
  if (forms.some(form => form.id === PROFILE_FORM_ID && settings(form).pull === true)) {
    warnings.push({
      code: 'PROFILE_DOWNLOAD_ON',
      value: PROFILE_FORM_ID,
      message: "Other people's profiles are going to tablets in this group. Switch it off on the editor's form sync screen."
    })
  }
  return warnings
}

module.exports = { formsSyncWarnings }
