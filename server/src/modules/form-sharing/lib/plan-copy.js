/**
 * Turns a verified release plus its downloaded files into what the copy writes: the destination form
 * id, the rewritten form.html, the media files and the forms.json entry. Pure, so every refusal is a
 * unit test; the route only does the writes.
 *
 * A form is code that runs on every tablet and in the editor, and the source (library or another
 * Tangerine) is not trusted, so form.html is re-checked here whatever the source already checked.
 * The markup is never re-serialised: an HTML round-trip can change a tangy-form, so the only edits
 * are the root id and exact media references, made on the original text.
 */
const { isSafeCallerDocId, escapeRegExp } = require('../../../util/safe-names.js')
const { inspect, unknownElements, pickId, setRootId, CopyError, refuse, randomSuffix } = require('../../../forms/group-form-writer')

const { collectScripts } = require('./scripts')
const { MEDIA_PATH, matchesType } = require('./release')

const FORM_INFO_FIELDS = ['description', 'searchSettings']

function decode (buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer) } catch (_) { return refuse('not UTF-8') }
}

/**
 * @param release verified release (verifyManifest)
 * @param files { path: Buffer } every release file, hash-checked
 * @param existingIds Set of ids taken in the destination group (forms.json ids and client folders)
 * @param registeredElements Set of custom element names the destination client defines
 */
function planCopy ({ release, catalogue = {}, files, existingIds, registeredElements, connection, signed, now, suffix = randomSuffix }) {
  const source = decode(files['form.html'])
  const $ = inspect(source)
  const scripts = collectScripts($)
  // verifyManifest already refuses both; repeated here because these become file paths below.
  if (!isSafeCallerDocId(release.form.id)) refuse('unsafe form id')
  for (const { path, contentType } of release.files) {
    if (path === 'form.html') continue
    if (!MEDIA_PATH.test(path)) refuse(`unsafe media path ${JSON.stringify(path)}`)
    if (!matchesType(contentType, files[path])) refuse(`${path} is not the ${contentType} it claims to be`)
  }
  const formId = pickId(release.form.id, existingIds, suffix)

  let formHtml = setRootId(source, formId)
  const media = []
  for (const { path } of release.files) {
    if (path === 'form.html') continue
    const name = path.slice('media/'.length)
    const fileName = `${formId}__${name}`
    formHtml = formHtml.replace(new RegExp(`assets/media/${escapeRegExp(name)}(?![A-Za-z0-9._-])`, 'g'), `assets/media/${fileName}`)
    media.push({ fileName, buffer: files[path] })
  }

  const entry = {
    id: formId,
    src: `./assets/${formId}/form.html`,
    title: typeof catalogue.title === 'string' && catalogue.title ? catalogue.title : release.form.id,
    ...Object.fromEntries(FORM_INFO_FIELDS.filter(k => catalogue[k] !== undefined).map(k => [k, catalogue[k]])),
    // Lands unlisted whatever the source says: a group admin reviews its scripts before listing it.
    listed: false,
    // forms.json ships to tablets: never a key, url or username here.
    sharedFrom: { connectionId: connection.id, sourceLabel: connection.label, shareId: release.shareId, version: release.version, licence: release.licence, copiedAt: now, signed: !!signed }
  }
  return { formId, formHtml, media, entry, scripts, unknownElements: unknownElements($, registeredElements) }
}

module.exports = { planCopy, inspect, unknownElements, decode, CopyError }
