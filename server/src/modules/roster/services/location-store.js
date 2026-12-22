/**
 * Reads and writes `<group>/location-list.json` and auto-discovered `<group>/locations/<name>.json` files.
 * Writes are atomic (temp + rename), run under `withListLock`, and bust the TangyModules process cache.
 */

const fs = require('fs-extra')
const path = require('path')

const GROUPS_DIR = '/tangerine/client/content/groups'
const GEO_LIST_FILE = 'location-list.json'
const DIMENSION_DIR = 'locations'

const { createSerializer } = require('../../../../../shared/util/serialise.js')

/** One change at a time per list file, keyed by absolute path. A merge is read-modify-write. */
const serialised = createSerializer()

/**
 * A group id or list name that is safe to put in a path: an allow-list, validated at the sink because the
 * route gates bypass for a superuser.
 */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function safeSegment (value, what) {
  // path.join's own error for a missing value is `The "path" argument must be of type string. Received
  // undefined`, which names neither the group nor the caller. Say what is actually wrong.
  if (typeof value !== 'string' || value === '') {
    throw new Error(`roster: a ${what} is required, received ${JSON.stringify(value)}`)
  }
  if (!SAFE_SEGMENT.test(value) || value.includes('..')) {
    const error = new Error(`roster: ${JSON.stringify(value)} is not a usable ${what} -- letters, ` +
      'digits, dot, dash and underscore only, and no "..".')
    error.badRequest = true
    error.code = 'UNSAFE_NAME'
    throw error
  }
  return value
}

function groupDir (groupId) {
  return path.join(GROUPS_DIR, safeSegment(groupId, 'group id'))
}

/**
 * @param {string} groupId
 * @param {string} [listName] - omit for the geographic list; otherwise the dimension list's file base
 *                              name, e.g. 'curriculum' -> locations/curriculum.json
 */
function listPath (groupId, listName) {
  return listName
    ? path.join(groupDir(groupId), DIMENSION_DIR, `${safeSegment(listName, 'list name')}.json`)
    : path.join(groupDir(groupId), GEO_LIST_FILE)
}

async function readList (groupId, listName) {
  const file = listPath(groupId, listName)
  if (!await fs.pathExists(file)) return null
  return fs.readJson(file)
}

/**
 * A list to merge into, created if absent.
 *
 * `levels` is only used when creating -- an existing list's levels are never rewritten by an import,
 * because every stored document is stamped against them.
 */
async function readOrCreateList (groupId, { listName, levels = [], id, name } = {}) {
  const existing = await readList(groupId, listName)
  if (existing) return existing
  return {
    id: id || listName || 'location-list',
    name: name || listName || 'Location List',
    locationsLevels: [...levels],
    locations: {},
    metadata: {}
  }
}

/**
 * Run `fn` (a whole read, merge, write of one list) with no other change to that list running.
 * Answers 503 `BUSY` if `fn` never started or 504 `TIMEOUT` if it is still running; names are validated first.
 */
function withListLock (groupId, listName, fn) {
  return serialised(listPath(groupId, listName), fn)
}

/**
 * Atomic write, with the module cache busted afterwards. NOT serialised by itself: call it inside
 * `withListLock` together with the read it merged from, or a concurrent merge is lost.
 */
async function writeList (groupId, locationList, { listName, tangyModules } = {}) {
  const file = listPath(groupId, listName)
  await fs.ensureDir(path.dirname(file))
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeJson(temp, locationList, { spaces: 2 })
  // rename is atomic within a filesystem, so a reader never sees a half-written list.
  await fs.move(temp, file, { overwrite: true })
  bustCache(tangyModules)
  return file
}

/**
 * Drop TangyModules' memoised lists.
 *
 * `getLocationLists`/`getLocationListsByLocationSrc` cache into `this.locationLists` on first read and
 * never invalidate, so without this a merged list stays invisible to the running server until restart.
 */
function bustCache (tangyModules) {
  if (tangyModules && tangyModules.locationLists) {
    tangyModules.locationLists = null
  }
}

/**
 * A group's `forms.json` as a Map of form id -> title, or an empty Map if absent.
 *
 * A class's `curriculum` checkbox stores subjects as `form-<uuid>` ids; this is where those ids get their
 * human name ("4 Kusimbua"). Read-only; safe to call per request.
 */
async function readFormTitles (groupId) {
  const file = path.join(groupDir(groupId), 'forms.json')
  if (!await fs.pathExists(file)) return new Map()
  const forms = await fs.readJson(file)
  return new Map((Array.isArray(forms) ? forms : [])
    .filter(form => form && form.id)
    .map(form => [String(form.id), String(form.title || form.id).trim()]))
}

/** The group's forms.json entries, whole; [] when there is none. For the import's form sync warnings. */
async function readFormsInfo (groupId) {
  const file = path.join(groupDir(groupId), 'forms.json')
  if (!await fs.pathExists(file)) return []
  const forms = await fs.readJson(file)
  return Array.isArray(forms) ? forms : []
}

module.exports = {
  safeSegment,
  GROUPS_DIR,
  GEO_LIST_FILE,
  DIMENSION_DIR,
  groupDir,
  listPath,
  readList,
  readFormTitles,
  readFormsInfo,
  readOrCreateList,
  writeList,
  withListLock,
  bustCache
}
