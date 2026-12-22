/**
 * Outbound connections: `api-keys` rows with `direction: 'outbound'`; a module never stores keys itself.
 * Keys are sealed with the master key and leave this file decrypted only via getOutboundForUse.
 */
const crypto = require('crypto')
const { isSafeGroupId, isSafeCallerDocId } = require('../util/safe-names.js')
const { isNotFound, getOrNull, mutateDoc } = require('../util/couch-docs.js')
const { seal, open } = require('./secrets')

const PREFIX = 'outbound:'
const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/
const MAX_PINS = 2

class OutboundError extends Error {
  constructor (code, message) {
    super(message)
    this.code = code
  }
}
const bad = (message) => { throw new OutboundError('BAD_CONNECTION', message) }
const notFound = () => { throw new OutboundError('NOT_FOUND', 'no such connection') }

function checkFilesHosts (filesHosts) {
  if (!Array.isArray(filesHosts) || !filesHosts.length || !filesHosts.every(h => typeof h === 'string' && HOSTNAME.test(h.toLowerCase()))) {
    bad('filesHosts must be one or more host names')
  }
  return filesHosts.map(h => h.toLowerCase())
}

function checkInput ({ groupId, module, scope, label, baseUrl, filesHosts, pins, secret }) {
  if (scope === 'site' ? groupId != null : !isSafeGroupId(groupId)) bad('groupId does not match the scope')
  if (!isSafeCallerDocId(module)) bad('unsafe module id')
  if (typeof label !== 'string' || !label.trim()) bad('label required')
  let url
  try { url = new URL(baseUrl) } catch (_) { bad('baseUrl is not a url') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) bad('baseUrl must be a plain https url')
  checkFilesHosts(filesHosts)
  const ids = Object.keys(pins || {})
  if (ids.length > MAX_PINS) bad(`at most ${MAX_PINS} pinned signing keys`)
  for (const id of ids) {
    let key
    try { key = crypto.createPublicKey(pins[id]) } catch (_) { bad(`pin ${id} is not a public key`) }
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1') bad(`pin ${id} is not a P-256 key`)
  }
  if (secret !== undefined && secret !== null && (typeof secret !== 'string' || !secret.trim())) bad('secret must be a non-empty string')
  return url
}

function publicView (doc) {
  return {
    id: doc._id.slice(PREFIX.length),
    groupId: doc.groupId,
    module: doc.module,
    scope: doc.scope,
    label: doc.label,
    baseUrl: doc.baseUrl,
    filesHosts: doc.filesHosts,
    pinnedKeyIds: Object.keys(doc.pins),
    hasSecret: !!doc.secretSealed,
    keyExpiresAt: doc.keyExpiresAt || null,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt,
    revokedAt: doc.revokedAt
  }
}

const usableBy = (doc, { groupId, module }) =>
  doc.direction === 'outbound' && !doc.revokedAt && doc.module === module && (doc.scope === 'site' || doc.groupId === groupId)

async function createOutbound (db, input, { key, now, newId = () => crypto.randomUUID() }) {
  const scope = input.scope === 'site' ? 'site' : 'group'
  const url = checkInput({ ...input, scope })
  const id = newId()
  const doc = {
    _id: `${PREFIX}${id}`,
    type: 'api-key',
    direction: 'outbound',
    groupId: scope === 'site' ? null : input.groupId,
    module: input.module,
    scope,
    label: input.label.trim(),
    baseUrl: url.origin + url.pathname.replace(/\/+$/, ''),
    filesHosts: checkFilesHosts(input.filesHosts),
    pins: { ...(input.pins || {}) },
    secretSealed: input.secret ? seal(input.secret.trim(), key, `${PREFIX}${id}`) : null,
    // What the provider said at connect time (/info key.expiresAt); shown, never enforced here.
    keyExpiresAt: input.secret && typeof input.keyExpiresAt === 'string' ? input.keyExpiresAt : null,
    createdBy: input.createdBy,
    createdAt: now,
    revokedAt: null
  }
  await db.put(doc)
  return publicView(doc)
}

async function listOutbound (db, { groupId, module }) {
  const { rows } = await db.allDocs({ include_docs: true, startkey: PREFIX, endkey: `${PREFIX}￰` })
  return rows.map(r => r.doc).filter(doc => usableBy(doc, { groupId, module })).map(publicView)
}

async function readRow (db, id) {
  if (!isSafeCallerDocId(id)) notFound()
  return (await getOrNull(db, `${PREFIX}${id}`)) || notFound()
}

/** Change the group's own live row, retrying on a conflict; the ownership check re-runs on each fresh copy. */
async function changeOwnedRow (db, id, { groupId, module }, change) {
  if (!isSafeCallerDocId(id)) notFound()
  try {
    return await mutateDoc(db, `${PREFIX}${id}`, doc => {
      if (doc.direction !== 'outbound' || doc.revokedAt || doc.module !== module || doc.groupId !== groupId) notFound()
      return change(doc)
    })
  } catch (e) { if (isNotFound(e)) notFound(); throw e }
}

async function getOutboundForUse (db, id, { groupId, module, key }) {
  const doc = await readRow(db, id)
  if (!usableBy(doc, { groupId, module })) notFound()
  return { ...publicView(doc), pins: doc.pins, secret: doc.secretSealed ? open(doc.secretSealed, key, doc._id) : null }
}

/** A site-wide row is revoked through the site screen (groupId null), never from a group. */
async function revokeOutbound (db, id, { groupId, module, now }) {
  return changeOwnedRow(db, id, { groupId, module }, doc => {
    Object.assign(doc, { revokedAt: now, secretSealed: null })
    return publicView(doc)
  })
}

/** Manual key rotation: same row and id, a newly sealed key (and, when given, the provider's current files hosts). Like revoke, only the owning group's row. */
async function replaceOutboundSecret (db, id, { groupId, module, secret, keyExpiresAt, filesHosts, key, now }) {
  if (typeof secret !== 'string' || !secret.trim()) bad('secret must be a non-empty string')
  const hosts = filesHosts === undefined ? undefined : checkFilesHosts(filesHosts)
  return changeOwnedRow(db, id, { groupId, module }, doc => {
    Object.assign(doc, { secretSealed: seal(secret.trim(), key, doc._id), keyExpiresAt: typeof keyExpiresAt === 'string' ? keyExpiresAt : null, keyReplacedAt: now, ...(hosts && { filesHosts: hosts }) })
    return publicView(doc)
  })
}

module.exports = { createOutbound, listOutbound, getOutboundForUse, revokeOutbound, replaceOutboundSecret, OutboundError }
