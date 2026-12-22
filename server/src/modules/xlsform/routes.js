/**
 * XLSForm API /api/v1/:groupId/xlsform: module gate, read routes, listed-form export (read budget, never unlisted
 * forms) and workbook import (untrusted upload, written as new unlisted forms, never over an existing one).
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const JSZip = require('jszip')
const log = require('tangy-log').log
const isAuthenticated = require('../../middleware/is-authenticated.js')
const { belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, holdsGroupPermission } = require('../../middleware/permitted.js')
const { xlsformReadLimiter, xlsformCheckLimiter, xlsformWriteLimiter } = require('../../middleware/rate-limit-auth.js')
const { limitedUpload } = require('../../security/body-limits.js')
const { assertSafeGroupId, isSafeCallerDocId, containedPath } = require('../../util/safe-names.js')
const { serialised, takenIds, writeCopy, pickId, setRootId, refuseWhileEditing, CopyError } = require('../../forms/group-form-writer.js')
// Called through the module object so a spec can make one conversion fail.
const convert = require('./lib/convert.js')
const { exportForm, groupLanguages, ConvertError } = convert
const { GuardError } = require('./lib/workbook-guard.js')
const { MODULE, enabledFor } = require('./enablement.js')
const { requireModule } = require('../module-enabled.js')

const PERMISSION = 'can_import_export_forms'
const MAX_EXPORT_IDS = 50
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// Forms the platform itself uses; the client's PLATFORM_FORMS (client/src/app/tangy-forms/form-listing.ts).
// The screen marks them so nobody exports "user-profile" by accident; they are not hidden.
const PLATFORM_FORMS = ['about', 'user-profile', 'reports', 'class-registration', 'student-registration', 'form-internal-behaviour', 'attendance', 'scores']
// An import never takes a platform id, even one the group lacks: the client hides or special-cases them.
const reservedIds = (dir) => new Set([...takenIds(dir), ...PLATFORM_FORMS])
// Location list ids the group already has: <client>/locations/<id>.json.
const takenListIds = (dir) => {
  try { return new Set(fs.readdirSync(path.join(dir, 'locations')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))) } catch (e) { return new Set() }
}

const MB = 1024 * 1024
// 20 files under `files` plus the `choices` field; multer answers 413 past any of these.
const UPLOAD_LIMITS = { fileSize: 5 * MB, files: 20, fields: 2, parts: 22, fieldSize: 64 * 1024, fieldNameSize: 100 }
// workbook-guard refuses with a bare code; what each tells the person who uploaded the file.
const GUARD_MESSAGES = {
  NOT_XLSX: 'this file is not an .xlsx workbook (an .xls, a password-protected or a damaged workbook is refused)',
  ZIP64: 'this workbook uses a zip format that is not accepted',
  TOO_MANY_ENTRIES: 'this workbook holds too many parts',
  TOO_LARGE: 'this workbook unpacks to more than the size allowed',
  RATIO: 'this workbook unpacks to far more than its file size',
  TOO_MANY_ROWS: 'a sheet in this workbook has too many rows',
  CELL_TOO_LONG: 'a cell in this workbook holds too much text'
}

const STATUS = {
  NOT_FOUND: 404, FORM_NOT_FOUND: 404, BAD_REQUEST: 400, INVALID_FORM_ID: 400, BAD_CHOICES: 400, UNREADABLE: 422,
  LOCKED: 409, BUSY: 503, TIMEOUT: 504 // editor lock and the shared write queue
}

class RouteError extends Error {
  constructor (code, message) { super(message); this.code = code }
}

function send (res, error) {
  const status = STATUS[error.code] || 500
  if (status === 500) log.error(`xlsform: ${error.stack || error.message}`)
  res.status(status).send({ ok: false, code: status === 500 ? 'SERVER_ERROR' : error.code, message: status === 500 ? 'internal error' : error.message })
}
const handle = (fn) => async (req, res, next) => { try { await fn(req, res, next) } catch (e) { send(res, e) } }

// "Marché du village" -> "Marche-du-village": the ASCII half of Content-Disposition.
const slug = (title) => String(title).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'form'
// A readable entry name: the title with filesystem-hostile characters replaced.
const entryName = (title) => String(title).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 100) || 'form'
// RFC 5987 value: encodeURIComponent plus the characters it leaves that attr-char forbids.
const rfc5987 = (s) => encodeURIComponent(s).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
const disposition = (title, ext) => `attachment; filename="${slug(title)}.${ext}"; filename*=UTF-8''${rfc5987(entryName(title))}.${ext}`

function register (app, deps = {}) {
  const groupsRoot = deps.groupsRoot || '/tangerine/groups'
  const tmpRoot = deps.tmpRoot || os.tmpdir()
  const isEnabled = deps.isEnabled || enabledFor(deps.instanceModules || [])

  const clientDir = (groupId) => { assertSafeGroupId(groupId); return path.join(groupsRoot, groupId, 'client') }
  const readForms = (dir) => {
    let forms
    try { forms = JSON.parse(fs.readFileSync(path.join(dir, 'forms.json'), 'utf8')) } catch (e) {
      if (e.code === 'ENOENT') return []
      throw e
    }
    return Array.isArray(forms) ? forms : []
  }
  const listed = (dir) => readForms(dir).filter(f => f && f.listed !== false && isSafeCallerDocId(f.id))

  const router = express.Router({ mergeParams: true })
  // Routes mount on every host (hookAvailable); a group that has not enabled the module sees nothing.
  router.use(requireModule(MODULE, isEnabled))

  // What the screen may offer this caller. Only hides buttons: every route keeps its own gate.
  router.get('/permissions', (req, res) => {
    const has = (permission) => holdsGroupPermission(req.user, req.params.groupId, permission)
    res.send({ importExport: has(PERMISSION), manageForms: has('can_manage_forms') })
  })

  router.get('/forms', permitOnGroupIf(PERMISSION), handle(async (req, res) => {
    res.send(listed(clientDir(req.params.groupId)).map(f => ({ id: f.id, title: f.title || f.id, platform: PLATFORM_FORMS.includes(f.id) })))
  }))

  // src is served as ./assets/<id>/form.html; on disk that is <client>/<id>/form.html. The entry's src
  // must resolve to exactly the entry's own file: a listed entry pointing at another (unlisted) form's
  // file would export it. The read path is then built from the checked id, never from src.
  const formFile = (dir, entry) => {
    const src = typeof entry.src === 'string' && entry.src ? entry.src : `./assets/${entry.id}/form.html`
    try {
      const own = containedPath(dir, `${entry.id}/form.html`)
      return containedPath(dir, src.replace(/^\.\//, '').replace(/^assets\//, '')) === own ? path.join(dir, entry.id, 'form.html') : null
    } catch (e) { return null }
  }

  router.get('/export', permitOnGroupIf(PERMISSION), handle(async (req, res) => {
    const groupId = req.params.groupId
    const raw = req.query.formIds
    if (typeof raw !== 'string' || !raw) throw new RouteError('BAD_REQUEST', 'formIds is required: a comma-separated list of form ids')
    const ids = [...new Set(raw.split(','))]
    if (ids.length > MAX_EXPORT_IDS) throw new RouteError('BAD_REQUEST', `at most ${MAX_EXPORT_IDS} forms per export`)
    for (const id of ids) if (!isSafeCallerDocId(id)) throw new RouteError('INVALID_FORM_ID', `${JSON.stringify(id)} is not a form id`)

    const dir = clientDir(groupId)
    const entries = listed(dir)
    const built = []
    for (const id of ids) {
      const notFound = () => new RouteError('FORM_NOT_FOUND', `form ${id} was not found`)
      const entry = entries.find(f => f.id === id)
      if (!entry) throw notFound()
      const file = formFile(dir, entry)
      let formHtml
      try { formHtml = file && fs.readFileSync(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'EISDIR') throw e }
      if (typeof formHtml !== 'string') throw notFound()
      let out
      try { out = await exportForm(formHtml) } catch (e) {
        if (e instanceof ConvertError) throw new RouteError('UNREADABLE', `form ${id} could not be converted: ${e.message}`)
        throw e
      }
      built.push({ id, title: entry.title || id, ...out })
    }
    const reports = built.map(({ id, title, report }) => ({ id, title, report }))
    log.info(`xlsform: ${req.user.name} exported ${ids} from ${groupId}`)

    if (req.query.dryRun === 'true') return res.send({ forms: reports })
    if (built.length === 1) {
      res.set({ 'Content-Type': XLSX, 'Content-Disposition': disposition(built[0].title, 'xlsx') })
      return res.send(built[0].buffer)
    }
    const zip = new JSZip()
    const used = new Set()
    for (const b of built) {
      const stem = entryName(b.title)
      let name = `${stem}.xlsx`
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem} (${n}).xlsx`
      used.add(name.toLowerCase())
      zip.file(name, b.buffer)
    }
    zip.file('report.json', JSON.stringify({ forms: reports }, null, 2))
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="xlsform-export.zip"` })
    res.send(await zip.generateAsync({ type: 'nodebuffer' }))
  }))

  // One file's conversion: a result, never a throw. An unexpected error keeps its detail in the log only.
  const convertOne = async (file, buffer, choices, ctx) => {
    try {
      return { file, ok: true, ...(await convert.importWorkbook(buffer, choices, { ...ctx, fileName: file })) }
    } catch (e) {
      if (e instanceof GuardError) return { file, ok: false, code: e.code, message: GUARD_MESSAGES[e.code] || 'this workbook was refused' }
      if (e instanceof ConvertError) return { file, ok: false, code: e.code, message: e.message }
      log.warn(`xlsform: import of ${JSON.stringify(file)} failed: ${e.stack || e.message}`)
      return { file, ok: false, code: 'UNREADABLE', message: 'this workbook could not be read' }
    }
  }

  // Multipart is read here, not globally: field `files` (up to 20) and an optional `choices`, a JSON
  // array matched to the files by position. ?dryRun=true converts and writes nothing.
  router.post('/import', permitOnGroupIfAll([PERMISSION, 'can_manage_forms']), handle(async (req, res) => {
    const groupId = req.params.groupId
    const dir = clientDir(groupId)
    const dryRun = req.query.dryRun === 'true'
    const tmp = fs.mkdtempSync(path.join(tmpRoot, 'xlsform-'))
    try {
      // limitedUpload answers a limit itself (plain-text 413) and never calls next; the response
      // ending is then the signal, so the finally below still removes the temp folder.
      const uploaded = await new Promise((resolve, reject) => {
        res.once('finish', () => resolve(false))
        res.once('close', () => resolve(false))
        limitedUpload(tmp, UPLOAD_LIMITS).any()(req, res, (err) => err ? reject(new RouteError('BAD_REQUEST', 'the upload could not be read')) : resolve(true))
      })
      if (!uploaded) return
      const files = req.files || []
      if (files.some(f => f.fieldname !== 'files')) throw new RouteError('BAD_REQUEST', 'workbooks must be sent under the field "files"')
      if (!files.length) throw new RouteError('BAD_REQUEST', 'no workbook was sent')

      let choices = []
      const raw = req.body && req.body.choices
      if (raw !== undefined) {
        try { choices = typeof raw === 'string' ? JSON.parse(raw) : null } catch (e) { choices = null }
        if (!Array.isArray(choices)) throw new RouteError('BAD_CHOICES', 'choices must be a JSON array, one entry per file in upload order')
      }

      // One at a time: each conversion may inflate up to the guard's total budget. Planned ids avoid
      // each other too, so a dry run shows the ids a real import would write.
      const planned = reservedIds(dir)
      const ctx = { takenIds: planned, takenLists: takenListIds(dir), groupLanguages: groupLanguages(dir) }
      const results = []
      for (const [i, f] of files.entries()) {
        const r = await convertOne(f.originalname, fs.readFileSync(f.path), choices[i], ctx)
        if (r.ok) planned.add(r.plannedId)
        if (r.ok) for (const l of r.locationLists) ctx.takenLists.add(l.id)
        results.push(r)
      }

      if (!dryRun) {
        refuseWhileEditing(groupId, req.user.name)
        // Converted already: only the id choice and the writes wait in the group's queue (30 s).
        await serialised(groupId, async () => {
          refuseWhileEditing(groupId, req.user.name)
          const taken = reservedIds(dir)
          const fail = (r, code, message) => {
            for (const k of Object.keys(r)) if (k !== 'file') delete r[k]
            Object.assign(r, { ok: false, code, message })
          }
          let stopped = false
          for (const r of results.filter(r => r.ok)) {
            // After a write failure (disk full, permissions) the rest are not attempted; the forms
            // already written keep their writtenId so the caller knows what landed.
            if (stopped) { fail(r, 'NOT_WRITTEN', 'not written: an earlier file in this upload could not be saved'); continue }
            try {
              const id = taken.has(r.plannedId) ? pickId(r.wantedId, taken) : r.plannedId
              const formHtml = id === r.plannedId ? r.formHtml : setRootId(r.formHtml, id)
              // Each list is new: 'wx' refuses to replace one that appeared since the conversion.
              for (const l of r.locationLists) {
                fs.mkdirSync(path.join(dir, 'locations'), { recursive: true })
                if (!/^[a-z0-9_-]+$/.test(l.id)) throw new Error('location list id ' + JSON.stringify(l.id) + ' is not a safe file name')
                fs.writeFileSync(path.join(dir, 'locations', l.id + '.json'), JSON.stringify(l.list), { flag: 'wx' })
              }
              writeCopy(dir, { formId: id, formHtml, media: [], entry: { id, title: r.title, src: `./assets/${id}/form.html`, listed: false } })
              taken.add(id)
              Object.assign(r, { writtenId: id, formHtml })
              log.info(`xlsform: ${req.user.name} imported ${JSON.stringify(r.file)} into ${groupId} as ${id}`)
            } catch (e) {
              if (e instanceof CopyError) { fail(r, e.code, e.message); continue }
              // writeCopy has already removed its own partial folder.
              log.error(`xlsform: writing ${JSON.stringify(r.file)} into ${groupId} failed: ${e.stack || e.message}`)
              fail(r, 'WRITE_FAILED', 'this form could not be saved on the server')
              stopped = true
            }
          }
        })
      }
      res.send({ results })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }))

  // GET budgets are the read one; a POST with ?dryRun=true the check one, a real import the write one.
  // Query only: the multipart body is not parsed yet when this runs, and must never pick the budget.
  const throttle = (req, res, next) => {
    if (req.method === 'GET') return xlsformReadLimiter(req, res, next)
    return (req.query.dryRun === 'true' ? xlsformCheckLimiter : xlsformWriteLimiter)(req, res, next)
  }
  // belongsToGroup keeps outsiders out of every route, /permissions included.
  app.use('/api/v1/:groupId/xlsform', isAuthenticated, belongsToGroup, throttle, router)
}

module.exports = { register }
