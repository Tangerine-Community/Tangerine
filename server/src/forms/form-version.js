/**
 * form-version: the version of the release that last shipped a form, on the root tangy-form of the
 * group's own form.html. A prod PWA/APK release stamps every form with its version tag (the editor
 * defaults it to the release time, 2026-11-26-14-30-05); an online survey release has no tag and
 * stamps its form with the release time in that format. qa releases stamp nothing.
 * The release's git tag on the group repo is the record of what each form was at that version.
 */
const fs = require('fs')
const path = require('path')
const { setRootAttr, OPEN_TAG } = require('./group-form-writer')

// Only client/<dir>/form.html: anything else in forms.json is not a file this writes.
const SRC = /^\.\/assets\/([A-Za-z0-9_-]+)\/form\.html$/

/** The app version format, in UTC: 2026-11-26-14-30-05. */
const versionAt = (date) => date.toISOString().slice(0, 19).replace(/[T:]/g, '-')

/** Stamps the given forms (default: every form in forms.json) in groupDir/client with version. */
function stampFormVersions ({ groupDir, formIds, version }) {
  const clientDir = path.join(groupDir, 'client')
  const forms = JSON.parse(fs.readFileSync(path.join(clientDir, 'forms.json'), 'utf8'))
  const srcOf = new Map((Array.isArray(forms) ? forms : []).map(f => [f && f.id, f && f.src]))
  for (const id of formIds || [...srcOf.keys()]) {
    const dir = (SRC.exec(String(srcOf.get(id))) || [])[1]
    const file = dir && path.join(clientDir, dir, 'form.html')
    if (!file || !fs.existsSync(file)) continue
    const html = fs.readFileSync(file, 'utf8')
    if (!OPEN_TAG.test(html)) continue
    const out = setRootAttr(html, 'form-version', version)
    if (out !== html) fs.writeFileSync(file, out)
  }
}

module.exports = { stampFormVersions, versionAt }
