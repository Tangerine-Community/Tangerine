/**
 * Routers for GET/PUT /app/:groupId/settings/app (appSettings) and /app/:groupId/settings/data-exports
 * (dataExports). Reads and writes only the keys server/src/group-settings.js allows.
 */
const express = require('express')
const fs = require('fs-extra')
const log = require('tangy-log').log
const { groupClientPath, assertSafeGroupId } = require('../util/safe-names.js')
const { formIdentifierNames } = require('../reporting-identifiers.js')
const { readAppSettings, applyAppSettings, applyPii, teachEnabled, DEFAULT_PII } = require('../group-settings.js')

const TRANSLATIONS = '/tangerine/translations/translations.json'

const appConfigPath = (groupId) => groupClientPath(groupId, './app-config.json')
const reportingConfigPath = (groupId) => {
  assertSafeGroupId(groupId)
  return `/tangerine/groups/${groupId}/reporting-config.json`
}


/** @returns {Promise<Array<{label, languageCode, languageDirection}>>} */
async function languages () {
  const list = await fs.readJson(TRANSLATIONS)
  return list.map(({ label, languageCode, languageDirection }) => ({ label, languageCode, languageDirection }))
}

async function readReportingConfig (groupId) {
  try {
    return await fs.readJson(reportingConfigPath(groupId))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/**
 * Writes `data` to a temp file beside `file`, then renames it over `file`.
 * @param {string} file target path
 * @param {object} data JSON value
 */
function writeJsonAtomicSync (file, data) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
  fs.renameSync(tmp, file)
}

/** Sends a refusal from group-settings.js as `{code, field}`, anything else as 500. */
const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (err) {
    if (err.code && err.status) return res.status(err.status).send({ code: err.code, field: err.field })
    log.error(err)
    res.status(500).send({ code: 'SERVER_ERROR' })
  }
}

const appSettings = express.Router({ mergeParams: true })
const dataExports = express.Router({ mergeParams: true })

appSettings.get('/', handle(async (req, res) => {
  const { groupId } = req.params
  const appConfig = await fs.readJson(appConfigPath(groupId))
  res.send({ settings: readAppSettings(appConfig), languages: await languages(), classEnabled: teachEnabled(appConfig) })
}))

appSettings.put('/', handle(async (req, res) => {
  const { groupId } = req.params
  const file = appConfigPath(groupId)
  const langs = await languages()
  const appConfig = fs.readJsonSync(file)
  const next = applyAppSettings(appConfig, req.body, { languages: langs, classEnabled: teachEnabled(appConfig) })
  writeJsonAtomicSync(file, next)
  res.send({ settings: readAppSettings(next) })
}))

dataExports.get('/', handle(async (req, res) => {
  const { groupId } = req.params
  const config = await readReportingConfig(groupId)
  const formIdentifiers = await formIdentifierNames(groupId)
  if (!config) return res.send({ pii: DEFAULT_PII, formIdentifiers, suggested: true })
  res.send({ pii: Array.isArray(config.pii) ? config.pii : [], formIdentifiers, suggested: false })
}))

dataExports.put('/', handle(async (req, res) => {
  const { groupId } = req.params
  const next = applyPii((await readReportingConfig(groupId)) || {}, req.body && req.body.pii)
  await fs.writeJson(reportingConfigPath(groupId), next, { spaces: 2 })
  res.send({ pii: next.pii })
}))

module.exports = { appSettings, dataExports }
