#!/usr/bin/env node
/*
 * Moves photos stored inside responses to client-uploads/<question>_<responseId>.jpg, the name a tablet uses,
 * and leaves a blob: marker as the answer. Without --apply it only counts.
 * Usage: move-photos-to-files <groupId ...|all> [--apply]
 */
const fs = require('fs'), path = require('path'), http = require('http'), https = require('https')
const COUCH = process.env.T_COUCHDB_ENDPOINT.replace(/\/?$/, '/')
const CONTENT = process.env.CONTENT_ROOT || '/tangerine/client/content/groups'
const APPLY = process.argv.includes('--apply')
const PREFIX = 'data:image/jpeg;base64,'
const PAGE = 20

const lib = COUCH.startsWith('https') ? https : http
const agent = new lib.Agent({ keepAlive: true, maxSockets: 4 })

/** One CouchDB request. @returns {Promise<{status:number, body:object}>} */
function couch(method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body && Buffer.from(JSON.stringify(body))
    const headers = data ? { 'content-type': 'application/json', 'content-length': data.length } : {}
    const req = lib.request(COUCH + url, { method, agent, headers }, res => {
      const parts = []
      res.on('data', d => parts.push(d)).on('error', reject).on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts)) }) } catch (e) { reject(e) }
      })
    }).on('error', reject)
    req.end(data)
  })
}

/** Decodes a stored photo. @returns {Buffer|null} null when it is not a complete JPEG. */
function decode(value) {
  const text = value.slice(PREFIX.length), bytes = Buffer.from(text, 'base64')
  return bytes.toString('base64') === text && bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : null
}

/** Writes the photo and reads it back. @returns {string} why it was not saved, or '' */
function save(file, bytes) {
  if (fs.existsSync(file)) return fs.readFileSync(file).equals(bytes) ? '' : 'another file has this name'
  if (!APPLY) return ''
  const temp = file + '.tmp', fd = fs.openSync(temp, 'w')
  try { fs.writeSync(fd, bytes, 0, bytes.length); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  if (!fs.readFileSync(temp).equals(bytes)) { fs.unlinkSync(temp); return 'the file on disk differs' }
  fs.renameSync(temp, file)
  return ''
}

/** Moves the photos of one group. @returns {Promise<number>} responses that could not be saved */
async function moveGroup(group) {
  const client = fs.realpathSync(path.join(CONTENT, group)), uploads = path.join(client, 'client-uploads')
  const sum = { docs: 0, responses: 0, photos: 0, bytes: 0, left: 0, failed: 0 }
  const leave = (id, name, why) => { sum.left++; console.log(`  left ${id} ${name}: ${why}`) }
  if (APPLY) {
    fs.mkdirSync(uploads, { recursive: true })
    const ignore = path.join(path.dirname(client), '.gitignore'), text = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : ''
    if (!text.split(/\r?\n/).some(l => l.trim() === 'client-uploads/')) {
      fs.appendFileSync(ignore, (text && !text.endsWith('\n') ? '\n' : '') + 'client-uploads/\n')
    }
  }
  for (let last; ;) {
    const from = last === undefined ? '' : `&skip=1&startkey=${encodeURIComponent(JSON.stringify(last))}`
    const page = await couch('GET', `${encodeURIComponent(group)}/_all_docs?include_docs=true&limit=${PAGE}${from}`)
    if (page.status !== 200) throw new Error(`CouchDB answered ${page.status} ${JSON.stringify(page.body)}`)
    if (!page.body.rows.length) break
    for (const { doc } of page.body.rows) {
      sum.docs++
      if (!doc || !Array.isArray(doc.items)) continue
      const moved = [], taken = {}
      for (const input of doc.items.reduce((all, i) => all.concat((i && i.inputs) || []), [])) {
        if (!input || input.tagName !== 'TANGY-PHOTO-CAPTURE' || typeof input.value !== 'string' || !input.value.startsWith('data:')) continue
        const name = `${input.name}_${doc._id}.jpg`
        if (!input.value.startsWith(PREFIX)) { leave(doc._id, input.name, 'not a JPEG'); continue }
        if (/[\/\\]|\.\./.test(name)) { leave(doc._id, input.name, 'unsafe file name'); continue }
        const bytes = decode(input.value)
        if (!bytes) { leave(doc._id, input.name, 'damaged photo'); continue }
        if (taken[name] && !taken[name].equals(bytes)) { leave(doc._id, input.name, 'two different photos with one question name'); continue }
        const why = save(path.join(uploads, name), bytes)
        if (why) { leave(doc._id, input.name, why); continue }
        taken[name] = bytes
        moved.push(bytes.length)
        input.value = `blob:file:///client-uploads/${encodeURIComponent(name)}`
      }
      if (!moved.length) continue
      if (APPLY) {
        const put = await couch('PUT', `${encodeURIComponent(group)}/${encodeURIComponent(doc._id)}`, doc)
        if (put.status !== 201 && put.status !== 202) {
          sum.failed++
          console.log(`  NOT SAVED ${doc._id}: ${put.status} ${put.body.reason}. Run again.`)
          continue
        }
      }
      sum.responses++
      sum.photos += moved.length
      sum.bytes += moved.reduce((a, b) => a + b, 0)
    }
    last = page.body.rows[page.body.rows.length - 1].id
  }
  if (sum.photos || sum.left || sum.failed) {
    console.log(`${group}: ${APPLY ? 'moved' : 'would move'} ${sum.photos} photos (${(sum.bytes / 1e6).toFixed(1)} MB) from ${sum.responses} responses; read ${sum.docs} documents, left ${sum.left}, not saved ${sum.failed}`)
  }
  return sum.failed
}

(async () => {
  const ids = process.argv.slice(2).filter(a => !a.startsWith('--'))
  if (!ids.length) { console.log('Usage: move-photos-to-files <groupId ...|all> [--apply]'); process.exit(1) }
  let failed = 0
  for (const group of ids[0] === 'all' ? fs.readdirSync(CONTENT).filter(n => n.startsWith('group-')) : ids) {
    try { failed += await moveGroup(group) } catch (e) { failed++; console.log(`${group}: STOPPED, ${e.message}`) }
  }
  console.log(APPLY ? 'finished' : 'finished, nothing was changed (add --apply to move)')
  process.exit(failed ? 2 : 0)
})()
