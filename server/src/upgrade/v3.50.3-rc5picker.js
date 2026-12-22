#!/usr/bin/env node
// 3.50.3-rc5picker: give every group the card-picker report. Writes the shipped client/report-picker.js and
// replaces the report form and editor dashboard where they are an unedited earlier default; --force copies all three.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const PICKER = 'client/report-picker.js'
const EARLIER_DEFAULTS = {
  'client/reports/form.html': [
    'b932dc73469ceab399a4dcdd7a69368c80ccdbf2336828551154dc0b09480187',
    '9b1fe0d58109e3f7d6a2865abf7bedb79d0446e03b9c12f349001cf457a9f2eb'
  ],
  'editor/index.html': [
    '6172e259f18a67686653cb0eb9fbf2c4d06979534972e5d3f8466be8590a4134',
    'ae402bc8805574087cf68d7f71e135de1ddd3ebaddd52c764b7c1ba24cee8400',
    'fdba8f765370bb04e49c8ca38232a15b431059d21356429dd5f3e0cb4f9ca186'
  ]
}

const sha256 = text => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n').replace(/ form-version="[^"]*"/, '')).digest('hex')

/**
 * Copies report-picker.js, the report form and the editor dashboard from the default content set into each group.
 * @param {{groupsDir: string, sourceDir: string, groupIds: string[], force: boolean}} options
 * @returns {Promise<{copied: number, kept: number, failed: number, keptFiles: string[]}>}
 */
async function copyReportPicker ({ groupsDir = '/tangerine/groups', sourceDir = '/tangerine/content-sets/default', groupIds, force = false } = {}) {
  const ids = groupIds || await require('../groups-list.js')()
  const result = { copied: 0, kept: 0, failed: 0, keptFiles: [] }
  for (const id of ids) {
    const groupDir = path.join(groupsDir, id)
    if (!fs.existsSync(path.join(groupDir, 'editor')) && !fs.existsSync(path.join(groupDir, 'client', 'reports'))) { continue }
    for (const page of [PICKER, ...Object.keys(EARLIER_DEFAULTS)]) {
      const file = path.join(groupDir, page)
      try {
        if (!fs.existsSync(path.dirname(file))) { continue }
        const source = fs.readFileSync(path.join(sourceDir, page), 'utf8')
        const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
        if (current !== null && sha256(current) === sha256(source)) { continue }
        const replace = force || page === PICKER || current === null || (EARLIER_DEFAULTS[page] || []).includes(sha256(current))
        if (!replace) {
          result.kept++
          result.keptFiles.push(`${id}/${page}`)
          console.log(`Kept edited ${id}/${page}; run with --force to replace it.`)
          continue
        }
        fs.writeFileSync(file, source)
        result.copied++
        console.log(`Report picker copied: ${id}/${page}`)
      } catch (e) {
        result.failed++
        console.log(`FAIL ${id}/${page}: ${e.message || e}`)
        if (page === PICKER) { break }
      }
    }
  }
  return result
}

async function go (argv = process.argv.slice(2)) {
  const report = await copyReportPicker({ force: argv.includes('--force') })
  console.log(`${report.copied} report file(s) copied, ${report.kept} edited file(s) kept, ${report.failed} failed.`)
  if (report.failed) { process.exitCode = 1 }
}

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { copyReportPicker, go }
