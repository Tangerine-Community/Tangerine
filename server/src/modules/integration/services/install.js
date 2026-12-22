/**
 * What enabling the `integration` module does to a destination (coach) group: two idempotent installs, each reporting created/updated/unchanged.
 * Deps are injected (no fs, no CouchDB). Enabling on the source group does nothing and is not an error.
 */

/**
 * The digest form definition (`integration-digest/form.html`): written by the worker, read by coach screens, never filled in.
 * It exists because a forms.json entry names a `src`. No HTML comments in it: the editor's form parser swallows them and what follows.
 */

const { getOrNull } = require('../../../util/couch-docs.js')

const MARKER_DOC_ID = 'integration-pipeline'

/**
 * The digest's forms.json entry, healed onto a group's form list. PURE.
 * `filterByLocation: true` is load-bearing: with it false every coach pulls every node's digest.
 *
 * @param {object[]} forms  the group's current forms.json, parsed.
 * @param {object} entry    the entry to install (this module's forms.json).
 * @returns {{forms: object[], outcome: 'created'|'updated'|'unchanged'}}
 */
function installDigestForm (forms, entry) {
  const list = Array.isArray(forms) ? forms : []
  const index = list.findIndex(form => form && form.id === entry.id)
  if (index === -1) {
    return { forms: [...list, entry], outcome: 'created' }
  }
  if (JSON.stringify(list[index]) === JSON.stringify(entry)) {
    return { forms: list, outcome: 'unchanged' }
  }
  // Replace outright rather than merge. A merge would preserve a hand-edited `filterByLocation:
  // false`, which is the single setting this heal exists to correct.
  const healed = [...list]
  healed[index] = entry
  return { forms: healed, outcome: 'updated' }
}

/**
 * The marker document: one row per destination group saying a cross-group link exists, and where the worker posts its heartbeat.
 * Created once and then left alone; a blind upsert would clobber the heartbeat.
 *
 * @returns {{outcome: 'created'|'unchanged'}}
 */
async function installPipelineMarker (db, { groupId, now }) {
  try {
    await db.get(MARKER_DOC_ID)
    return { outcome: 'unchanged' }
  } catch (error) {
    if (!error || error.status !== 404) throw error
  }
  await db.put({
    _id: MARKER_DOC_ID,
    type: 'integration-pipeline-marker',
    schemaVersion: 1,
    groupId,
    installedAt: now,
    // Device-read-only, same reason as the digest itself: `isPushableDoc` refuses `rosterOwned`
    // client-side and `_design/roster-guard` refuses a non-admin writer server-side.
    rosterOwned: true,
    pipelines: [],
    status: {}
  })
  return { outcome: 'created' }
}

/**
 * A group's location list, flattened to `{levels, nodesByLevel}`. PURE.
 *
 * The worker's startup pre-flight has to refuse to run when a node id it would emit does not exist in
 * the DESTINATION group's list -- location node ids are minted per list (`generateID(8)`), not
 * globally, so two groups only share ids when the same list file was seeded into both, and a silent
 * miss produces a digest that syncs to nobody.
 *
 * The worker cannot read that file: it is a file in the Tangerine container and the two containers
 * share no filesystem, by design. So the snapshot is written into the marker document, which the
 * worker already reads with the credential it already holds. No new mount, no new credential, no HTTP
 * client, no third secret.
 *
 * ponytail: the snapshot is refreshed on enable, so an admin who adds a school afterwards must
 * re-enable (`?force=true`) before the worker will emit it. `stampedAt` is written so pre-flight can
 * say "the list is from <date>" instead of failing with no explanation. Watch it, not a live read.
 */
function flattenLocationList (list) {
  const levels = (list && list.locationsLevels) || []
  const nodesByLevel = {}
  for (const level of levels) nodesByLevel[level] = []
  const walk = (nodes, depth) => {
    const level = levels[depth]
    for (const node of Object.values(nodes || {})) {
      if (!node) continue
      const id = node.id !== undefined ? String(node.id) : null
      if (level && id && !nodesByLevel[level].includes(id)) nodesByLevel[level].push(id)
      if (node.children) walk(node.children, depth + 1)
    }
  }
  walk((list && list.locations) || {}, 0)
  return { levels, nodesByLevel }
}

/**
 * Refresh the marker's location snapshot without touching the worker's heartbeat.
 * Read-modify-write of one field, never a fresh `put`: the worker owns `status` on the same doc.
 *
 * @returns {{outcome: 'updated'|'unchanged'|'absent'}}
 */
async function updateMarkerLocations (db, { locations, now }) {
  const marker = await getOrNull(db, MARKER_DOC_ID)
  if (!marker) return { outcome: 'absent' }
  const next = { ...locations, stampedAt: now }
  const current = marker.locations || {}
  if (JSON.stringify({ ...current, stampedAt: now }) === JSON.stringify(next)) {
    return { outcome: 'unchanged' }
  }
  await db.put({ ...marker, locations: next })
  return { outcome: 'updated' }
}

/**
 * The marker that tells this module's generated manifest from a group's hand-written file
 * (without it each enable would preserve the previous output as the group's).
 */
const GENERATED_BANNER = '// GENERATED by the Tangerine integration module on enable.'

/** Where a group's own pre-existing `alternative-scripts.js` is moved to, so it still runs. */
const PRESERVED_NAME = 'group-local.js'

/**
 * `alternative-scripts.js`: a plain ESM manifest importing everything in `./modules/` (nothing builds this path), sorted so a re-enable is a no-op.
 * Not `custom-scripts.js`, which content-set builds emit and the next APK release erases. PURE.
 */
function renderModuleScripts (files) {
  const imports = [...(files || [])]
    // - Filenames come from the group's `client/modules/`, which editors can write: a quote in a name would close the
    // import string and be rewritten on every enable. Filter, do not quote (quoting would hide the bad file).
    .filter(name => /^[A-Za-z0-9._-]+\.js$/.test(name) && !name.includes('..'))
    .sort().map(name => `import './modules/${name}'`)
  return [
    GENERATED_BANNER,
    '// Do not edit. Add or remove files in ./modules/ instead -- the next module enable rewrites',
    '// this list from that directory.',
    '',
    ...imports,
    ''
  ].join('\n')
}

/** Does this file carry anything that runs, as opposed to comments and whitespace? */
function hasCode (text) {
  if (typeof text !== 'string') return false
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .trim().length > 0
}

/**
 * What to write for a group's `alternative-scripts.js`, and what to rescue first. PURE.
 * A group's hand-written file is moved into `./modules/`, never overwritten; comment-only placeholders are dropped.
 *
 * @param {string|null} existing     the group's current file, or null when it has none.
 * @param {string[]} moduleFiles     the files this module ships into `./modules/`.
 * @returns {{preserve: ?{name: string, content: string}, manifest: string}}
 */
function planScriptInstall ({ existing, moduleFiles } = {}) {
  const isOurs = typeof existing === 'string' && existing.includes(GENERATED_BANNER)
  const preserve = !isOurs && hasCode(existing)
    ? { name: PRESERVED_NAME, content: existing }
    : null
  const files = preserve ? [PRESERVED_NAME, ...(moduleFiles || [])] : [...(moduleFiles || [])]
  return { preserve, manifest: renderModuleScripts(files) }
}

module.exports = {
  MARKER_DOC_ID,
  GENERATED_BANNER,
  PRESERVED_NAME,
  installDigestForm,
  installPipelineMarker,
  flattenLocationList,
  updateMarkerLocations,
  renderModuleScripts,
  planScriptInstall
}
