/**
 * `GET /api/:groupId/sync/manifest`: which document ids this device may download, from the `syncManifest` index.
 * Keys come from the server-resolved scope (the client sends only a cursor and limit). Mount before `/api/:groupId/:docId`.
 */
const axios = require('axios')
const { couchUrl } = require('../util/couch-url.js')
const { resolveSyncDetails, formIsNotPulled } = require('../security/pull-scope.js')
const { manifestKeysFor } = require('../../../shared/sync/manifest-view-map.js')
const { sentUnavailable } = require('../util/couch-docs.js')

const VIEW = 'syncManifest'
const DEFAULT_LIMIT = 1000
const MAX_LIMIT = 1000

/**
 * - The view is read over raw HTTP, not PouchDB: `db.query()` silently drops `startkey_docid`, so the cursor never advances.
 * `groupId` is interpolated into the path, safe only because every `:groupId` route sits behind `validateGroupParam` / `isSafeGroupId`.
 */
function viewUrl (groupId, options) {
  const params = new URLSearchParams()
  params.set('startkey', JSON.stringify(options.startkey))
  params.set('endkey', JSON.stringify(options.endkey))
  params.set('limit', String(options.limit))
  params.set('update_seq', 'true')
  if (options.stale) { params.set('stale', 'ok') }
  if (options.startkey_docid) {
    params.set('startkey_docid', options.startkey_docid)
    params.set('skip', '1')
  }
  // `T_COUCHDB_ENDPOINT` carries its own trailing slash and its admin credentials.
  return couchUrl(`${groupId}/_design/${VIEW}/_view/${VIEW}?${params.toString()}`)
}

async function queryView (groupId, options) {
  const response = await axios.get(viewUrl(groupId, options))
  return response.data || {}
}

/**
 * The cursor is (which key, which document id within it): the manifest is the union of several keys
 * and CouchDB cannot page a multi-key query, so the cursor names the key it is in.
 */
function encodeCursor (keyIndex, docId) {
  return Buffer.from(JSON.stringify({ k: keyIndex, d: docId || '' }), 'utf8').toString('base64')
}

// null = no cursor (first page); undefined = a cursor was sent and it is not one of ours. The route
// answers the second with 400: silently restarting from page 1 hands the device a first page it reads
// as the continuation it asked for.
function decodeCursor (raw) {
  if (raw === undefined || raw === '') { return null }
  if (typeof raw !== 'string') { return undefined }
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
    if (!parsed || typeof parsed.k !== 'number' || typeof parsed.d !== 'string') { return undefined }
    if (!Number.isInteger(parsed.k) || parsed.k < 0) { return undefined }
    return parsed
  } catch (e) {
    return undefined
  }
}

/**
 * A clustered `update_seq` has many spellings for one state — 19 distinct strings over 20 idle reads
 * at q=8 — so it is compared on its NUMERIC PREFIX, which is the SUM of the per-shard sequences and
 * is therefore order-invariant.
 */
function seqPrefix (seq) {
  // - An absent sequence is not sequence zero (`Number('')` is 0 and would win the minimum below).
  if (seq === undefined || seq === null || String(seq).trim() === '') { return null }
  const n = Number(String(seq).split('-')[0])
  return Number.isFinite(n) ? n : null
}

/**
 * The lowest sequence any page reported, which is what the device checkpoints at (not the last one):
 * anything a page could have missed is newer than the oldest state any page was served from. See ADR-001 step 3.
 */
function lowerSeq (current, candidate) {
  const candidatePrefix = seqPrefix(candidate)
  if (candidatePrefix === null) { return current }
  if (current === null) { return candidate }
  return candidatePrefix < seqPrefix(current) ? candidate : current
}

/**
 * Walk the caller's keys from the cursor, taking at most `limit` VIEW ROWS — not at most `limit`
 * ids. The budget bounds the read; the post-filter then removes what the view cannot know about, so
 * a page legitimately returns fewer ids than rows.
 */
async function collectPage (groupId, keys, cursor, limit, syncDetails, stale) {
  const ids = []
  let viewRows = 0
  let lowest = null
  let next = null
  let keyIndex = cursor ? cursor.k : 0
  let startDocId = cursor && cursor.d ? cursor.d : null

  while (keyIndex < keys.length) {
    const want = limit - viewRows
    if (want <= 0) {
      next = { k: keyIndex, d: startDocId }
      break
    }
    const options = {
      startkey: keys[keyIndex],
      endkey: keys[keyIndex],
      // One more than needed: the extra row is how the run learns there IS a next page, without a
      // second query and without a count.
      limit: want + 1,
      update_seq: true
    }
    if (stale) { options.stale = 'ok' }
    if (startDocId) {
      // - Never `skip: <offset>` for paging (it walks from the start); `skip: 1` only steps past the inclusive cursor row.
      options.startkey_docid = startDocId
    }
    const result = await queryView(groupId, options)
    const rows = result.rows || []
    viewRows += Math.min(rows.length, want)
    lowest = lowerSeq(lowest, result.update_seq)

    const overflow = rows.length > want
    const usable = overflow ? rows.slice(0, want) : rows
    for (const row of usable) {
      // The form veto only; a form absent from `forms.json` is not vetoed. The rule lives in `pull-scope.js`.
      if (formIsNotPulled({ form: { id: row.value } }, syncDetails.formInfos)) { continue }
      ids.push(row.id)
    }

    if (overflow) {
      next = { k: keyIndex, d: usable[usable.length - 1].id }
      break
    }
    keyIndex++
    startDocId = null
  }

  return { ids, viewRows, lowest, next }
}

module.exports = async function groupSyncManifest (req, res) {
  const groupId = req.params.groupId
  const userProfileId = req.userProfileId

  let syncDetails
  try {
    syncDetails = await resolveSyncDetails(groupId, userProfileId)
  } catch (e) {
    if (sentUnavailable(res, e)) return
    return res.status(500).send({ manifest: false, reason: 'scope-unresolved' })
  }

  // - No scope is refused, never answered with an empty manifest (the device would bank it as fully synced).
  if (!syncDetails) {
    return res.send({ manifest: false, reason: 'scope-not-supported' })
  }

  // - The device id comes from the verified credential and is required here: without it the
  // `issue-device` key is `[..., null]` and issues addressed to this device would never arrive.
  const keys = manifestKeysFor({ ...syncDetails, deviceId: req.deviceCredential && req.deviceCredential.deviceId }, 'client')
  const requested = parseInt(req.query.limit, 10)
  const limit = Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_LIMIT) : DEFAULT_LIMIT
  const cursor = decodeCursor(req.query.cursor)
  if (cursor === undefined) {
    return res.status(400).send({ manifest: false, reason: 'invalid-cursor' })
  }

  let page
  try {
    page = await collectPage(groupId, keys, cursor, limit, syncDetails, true)

    // - A cold index answers 200 with zero rows; one blocking read (no `stale`) builds it.
    // - Key the guard on the view's row count, never the filtered ids (a fully vetoed page is not a cold index).
    if (page.viewRows === 0 && !cursor) {
      page = await collectPage(groupId, keys, cursor, limit, syncDetails, false)
    }
  } catch (e) {
    return res.status(502).send({ manifest: false, reason: 'index-unavailable' })
  }

  // The caller's own profile, never emitted by the view; added unconditionally (even when `syncCreatedByMe`
  // is false, or the device is stranded) on the first page only.
  const ids = cursor ? page.ids : Array.from(new Set([userProfileId, ...page.ids]))

  return res.send({
    manifest: true,
    ids,
    updateSeq: page.lowest,
    updateSeqPrefix: seqPrefix(page.lowest),
    cursor: page.next ? encodeCursor(page.next.k, page.next.d) : null,
    complete: !page.next
  })
}
