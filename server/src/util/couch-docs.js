/**
 * One way to read and change a CouchDB document: `mutateDoc` re-reads, applies `change(doc)` and saves,
 * retrying on 409. `change` may run more than once, so keep it to edits of `doc`, never a side effect.
 * Errors are thrown, never swallowed (409 after `attempts`, 504 on timeout, 404 without a `seed`); a failed read is never answered with a seed.
 */

/** A missing document, in every shape PouchDB and CouchDB report one. */
const isNotFound = (e) => !!e && (e.status === 404 || e.statusCode === 404 || e.name === 'not_found' || e.error === 'not_found')

const isConflict = (e) => !!e && (e.status === 409 || e.statusCode === 409 || e.name === 'conflict')
// A validator (the roster guard) refused this document: permanent for this write, not an outage.
const isForbidden = (e) => !!e && (e.status === 403 || e.statusCode === 403 || e.name === 'forbidden')

// The status to answer when CouchDB refused this document (validator, malformed, too large), else null.
// A 400 counts only for a named document error; a 401 never counts (the server's own credential is wrong).
const DOCUMENT_ERRORS_400 = ['doc_validation', 'bad_request']
function recordRefusalStatus (e) {
  if (isForbidden(e)) { return 403 }
  const status = e && (e.status || e.statusCode)
  if (status === 400 && DOCUMENT_ERRORS_400.includes(e.name)) { return 400 }
  return status === 413 ? 413 : null
}

const httpError = (status, message) => Object.assign(new Error(message), { status })

/** The document, or null when it does not exist. Any other failure is thrown. */
async function getOrNull (db, id, options) {
  try {
    return options ? await db.get(id, options) : await db.get(id)
  } catch (e) {
    if (isNotFound(e)) return null
    throw e
  }
}

async function mutateDoc (db, id, change, { seed, attempts = 5, timeoutMs = 10000, label = id } = {}) {
  let timer
  let timedOut = false
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { timedOut = true; reject(httpError(504, `Saving ${label} timed out`)) }, timeoutMs)
  })
  const attempt = async () => {
    for (let i = 1; ; i++) {
      let doc = await getOrNull(db, id)
      if (!doc) {
        if (!seed) throw httpError(404, `${label} does not exist`)
        doc = { ...seed(), _id: id }
      }
      const result = await change(doc)
      // The caller was already told it failed; saving now would make the screen wrong.
      if (timedOut) return result
      try {
        await db.put(doc)
        return result
      } catch (e) {
        if (!isConflict(e)) throw e
        if (i >= attempts) throw httpError(409, `${label} kept changing; not saved`)
      }
    }
  }
  try {
    return await Promise.race([attempt(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The save rule: a reader returns null only for a 404; a writer either saves or throws (never `false`/`undefined`).
 * `unavailable(code, cause)` wraps any other CouchDB failure as a 503; in a route's catch, `if (sentUnavailable(res, e)) return`.
 */
function unavailable (code, cause) {
  return Object.assign(new Error(`${code}: ${(cause && cause.message) || cause || 'CouchDB unavailable'}`), { status: 503, code })
}
const isUnavailable = (e) => !!e && e.status === 503 && typeof e.code === 'string'
/** In a route's catch: answer 503 for an outage. Returns true when it answered. */
function sentUnavailable (res, e) {
  if (!isUnavailable(e)) return false
  require('tangy-log').log.warn(e.message)
  res.status(503).send({ error: e.code })
  return true
}

module.exports = { isNotFound, isConflict, isForbidden, recordRefusalStatus, getOrNull, mutateDoc, unavailable, isUnavailable, sentUnavailable }
