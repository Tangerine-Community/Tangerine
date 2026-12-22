/**
 * Helpers for create-group installing a content set over a group /nest/group/create just built
 * (owner 2026-11-25, F1 + F2). See content-set-install.spec.js.
 */
const fs = require('fs-extra')
const axios = require('axios')
const { isSafeGroupId } = require('../../util/safe-names.js')
const { writeFormsList } = require('../../forms/forms-list.js')

// The entries GroupService.create writes itself (group.service.ts, "forms.json"). Every other entry in
// a just-created group's forms.json was added by a module's groupNew hook.
const BASE_FORM_IDS = ['user-profile', 'reports']

/** Entries the module hooks added that the content set's own list does not already have. */
function moduleFormEntries (createdForms, contentSetForms) {
  const listed = new Set(contentSetForms.map(f => f.id))
  return createdForms.filter(f => !BASE_FORM_IDS.includes(f.id) && !listed.has(f.id))
}

/** Add the module entries back on top of the content set's forms.json. Returns the resulting list. */
function keepModuleForms (formsPath, createdForms, io = { read: (p) => fs.readJsonSync(p), write: writeFormsList }) {
  const contentSetForms = io.read(formsPath)
  const add = moduleFormEntries(createdForms, contentSetForms)
  if (!add.length) return contentSetForms
  const forms = [...contentSetForms, ...add]
  io.write(formsPath, forms)
  return forms
}

// Same set scripts/remove-group.js removes.
const GROUP_DATABASE_SUFFIXES = ['', '-conflict-revs', '-devices', '-accounts', '-log', '-reporting', '-reporting-sanitized']

function couch () {
  return axios.create({ baseURL: (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '') })
}

const defaultRollbackIo = {
  rm: (p) => fs.remove(p),
  removeGroupDoc: async (groupId) => {
    const { data } = await couch().get(`/groups/${encodeURIComponent(groupId)}`)
    await couch().delete(`/groups/${encodeURIComponent(groupId)}?rev=${encodeURIComponent(data._rev)}`)
  },
  removeDatabase: async (db) => {
    try { await couch().delete(`/${encodeURIComponent(db)}`) } catch (e) {
      if (!(e.response && e.response.status === 404)) throw e
    }
  }
}

/**
 * Undo a group create that failed part way: its folder, content link, groups doc and databases.
 * Every step is tried; failures are reported, not allowed to stop the rest.
 */
async function rollbackGroup (groupId, io = defaultRollbackIo) {
  if (!isSafeGroupId(groupId)) throw new Error(`refusing to roll back ${JSON.stringify(groupId)}: not a group id`)
  const steps = [
    () => io.rm(`/tangerine/groups/${groupId}`),
    () => io.rm(`/tangerine/client/content/groups/${groupId}`),
    () => io.removeGroupDoc(groupId),
    ...GROUP_DATABASE_SUFFIXES.map(suffix => () => io.removeDatabase(`${groupId}${suffix}`))
  ]
  for (const step of steps) {
    try { await step() } catch (e) { console.error(`rollback ${groupId}: ${e.message}`) }
  }
}

module.exports = { BASE_FORM_IDS, moduleFormEntries, keepModuleForms, rollbackGroup, GROUP_DATABASE_SUFFIXES }
