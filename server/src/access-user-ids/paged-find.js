/**
 * One paged `db.find` for every roster-shaped read. Core server: it must not require a module.
 * Pages by CouchDB bookmark (stable under writes); falls back to `skip` only for bookmark-less test adapters.
 * `maxDocs` is a ceiling that throws: a truncated read would revoke access nobody asked to revoke.
 */

// `db.find` is a PLUGIN, and `server/src/db.js` does not register it -- `express-app.js:18` does, at boot.
// So an unregistered call works inside a request and throws `db.find is not a function` from a script, an
// upgrade or a test harness. Register it here too; `plugin()` is idempotent.
require('pouchdb').plugin(require('pouchdb-find'))

const PAGE_SIZE = Number(process.env.T_ROSTER_PAGE_SIZE || 1000)
const MAX_DOCS = Number(process.env.T_ROSTER_MAX_DOCS || 200000)

/**
 * Every document matching `selector`, read a page at a time.
 *
 * @param {object} db                 a group database handle
 * @param {object} selector           a Mango selector, always a literal -- no request value reaches one
 * @param {object} [options]
 * @param {number} [options.pageSize] docs per request
 * @param {number} [options.maxDocs]  refuse, loudly, past this many
 * @param {string[]} [options.fields] project only these fields
 * @param {function} [options.onPage] called with each page; return nothing to skip accumulating
 * @returns {Promise<object[]>}       the accumulated docs, or `[]` when `onPage` consumed them
 */
async function findAll (db, selector, { pageSize = PAGE_SIZE, maxDocs = MAX_DOCS, fields, onPage } = {}) {
  const collected = []
  let bookmark = null
  let useBookmarks = null   // undecided until the first page answers
  let skip = 0
  let total = 0

  for (;;) {
    const query = { selector, limit: pageSize }
    if (fields) query.fields = fields
    if (useBookmarks && bookmark) query.bookmark = bookmark
    else if (skip) query.skip = skip

    const result = await db.find(query)
    const docs = result.docs || []
    total += docs.length
    if (total > maxDocs) {
      throw new Error(`findAll read past ${maxDocs} documents for ${JSON.stringify(selector)}. ` +
        'Raise T_ROSTER_MAX_DOCS deliberately, or narrow the read -- a truncated answer would be written ' +
        'back as if it were complete.')
    }

    if (onPage) await onPage(docs)
    else collected.push(...docs)

    if (docs.length < pageSize) break

    // Choose the cursor once, on the first page; switching per page can duplicate rows.
    if (useBookmarks === null) useBookmarks = !!(result.bookmark && result.bookmark !== bookmark)
    if (useBookmarks) {
      // A full page and no way to ask for the next one. Stopping here would return a SHORT table that the
      // reconcilers write back in full, and falling back to `skip` would re-read what the bookmarks
      // already returned. Neither is recoverable, so refuse out loud.
      if (!result.bookmark || result.bookmark === bookmark) {
        throw new Error(`findAll got a full page of ${pageSize} but no advancing bookmark for ` +
          `${JSON.stringify(selector)}. Refusing to return a partial table.`)
      }
      bookmark = result.bookmark
    } else {
      skip += docs.length
    }
  }

  return collected
}

module.exports = { findAll, PAGE_SIZE, MAX_DOCS }
