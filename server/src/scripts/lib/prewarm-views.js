/**
 * Vendored from couchdb-wedge/lib/PreWarmViews.js (Tangerine used only this function; vendoring it
 * dropped couchdb-wedge's vulnerable dependency tree).
 *
 * Walks every database, finds its design docs, and issues a `?limit=0` query against each view,
 * one at a time, which makes CouchDB build that index and answer only when it is built.
 *
 * - Before each view it waits until CouchDB is not indexing or compacting, so a warm-up never piles
 *   onto a build already running. Replication is not waited on: a continuous one never ends.
 * - A failed request (CouchDB restarting, a proxy timeout) is retried every `pollMs` until the
 *   service answers, and the walk carries on from that step; views already warmed are not queried
 *   again. A 404 (database or design doc deleted meanwhile) is skipped, not retried forever.
 * - A 500 whose error is `timeout` is asked again too: CouchDB goes on building that index.
 * - Any other 500 is asked 3 times in all, then skipped and named in the result.
 * - The endpoint carries the admin credentials, so log lines name paths, never the endpoint.
 */
const axios = require('axios')

const MAX_500_TRIES = 3
const BUSY = ['indexer', 'view_compaction', 'database_compaction', 'search_indexer']
const defaultSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Makes a GET that retries while CouchDB is unreachable (no answer, or 502/503/504 from a proxy) or answers
 * 500 `timeout`. Any other 500 is tried 3 times; after that, and for any other HTTP error, it logs and answers null.
 * @param {object} options - `target` endpoint, plus optional `get`, `sleep`, `log`, `pollMs`, `onSkip(path, status)`.
 * @returns {function(string): Promise<object|null>}
 */
function createFetch ({ target, get = axios.get, sleep = defaultSleep, log = console.log, pollMs = 5000, onSkip = () => {} }) {
  const base = String(target).replace(/\/+$/, '')
  return async (path) => {
    for (let tries500 = 0; ;) {
      try {
        return (await get(base + path)).data
      } catch (error) {
        const status = error.response && error.response.status
        const building = status === 500 && error.response.data && error.response.data.error === 'timeout'
        if (status === 500 && !building) { tries500++ }
        const retry = !status || building || [502, 503, 504].includes(status) || (status === 500 && tries500 < MAX_500_TRIES)
        if (!retry) { log(`prewarm: ${path} answered ${status}, skipped`); onSkip(path, status); return null }
        log(`prewarm: ${path} failed (${error.message}); retrying in ${pollMs / 1000} s`)
        await sleep(pollMs)
      }
    }
  }
}

const viewPath = (db, ddocId, view) => `/${encodeURIComponent(db)}/${ddocId}/_view/${encodeURIComponent(view)}?limit=0`

/**
 * Builds one view and resolves when its index is built.
 * @param {object} options - See `createFetch`.
 * @param {string} db - Database name.
 * @param {string} view - View name, which is also its design doc's name.
 */
async function buildView (options, db, view) {
  await createFetch(options)(viewPath(db, `_design/${view}`, view))
}

/**
 * Builds every view of every database, one at a time.
 * @param {object} options - See `createFetch`, plus optional `onlyDatabase`, a filter on the database name.
 * @returns {Promise<string[]>} The paths it skipped, without those that answered 404.
 */
async function prewarmViews (options) {
  const { sleep = defaultSleep, log = console.log, pollMs = 5000, onlyDatabase = () => true } = options
  const skipped = []
  const fetch = createFetch({ ...options, onSkip: (path, status) => { if (status !== 404) skipped.push(path) } })

  const waitUntilIdle = async () => {
    for (;;) {
      const busy = ((await fetch('/_active_tasks')) || []).filter(task => BUSY.includes(task.type))
      if (busy.length === 0) { return }
      log(`prewarm: CouchDB busy (${busy.map(task => task.type).join(', ')}); waiting`)
      await sleep(pollMs)
    }
  }

  for (const db of ((await fetch('/_all_dbs')) || []).filter(onlyDatabase)) {
    const listing = await fetch(`/${encodeURIComponent(db)}/_all_docs?startkey="_design/"&endkey="_design0"&include_docs=true`)
    for (const row of (listing && listing.rows) || []) {
      const views = row.doc && row.doc.views
      for (const name of Object.keys(views || {})) {
        const path = viewPath(db, row.id, name)
        await waitUntilIdle()
        log(`start index: ${path}`)
        await fetch(path)
        log(`end index: ${path}`)
      }
    }
  }
  return skipped
}

module.exports = prewarmViews
module.exports.buildView = buildView
module.exports.createFetch = createFetch
