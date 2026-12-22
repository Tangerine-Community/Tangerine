#!/usr/bin/env node

if (process.argv[2] === '--help') {
  console.log('Create a group given a label and an optional content set.')
  console.log('A local content set is any directory found in the /tangerine/content-sets/ directory.')
  console.log('Usage:')
  console.log('       create-group <label> [contentSet]')
  console.log('')
  console.log('Examples:')
  console.log('       create-group "New Group A"')
  console.log('       create-group "New Group B" case-module')
  console.log('       create-group "New Group C" https://github.com/rjsteinert/tangerine-content-set-test.git')
  process.exit()
}

const util = require('util');
const exec = util.promisify(require('child_process').exec)
const execFile = util.promisify(require('child_process').execFile)
const fs = require('fs-extra')
const axios = require('axios')
const { unlistUserProfileIn } = require('./unlist-user-profile')
const { keepModuleForms, rollbackGroup } = require('./content-set-install')
const { ensureDefaultReportingConfig } = require('../../group-settings.js')

// A content set's app-config.defaults.json is the base for the new group's app-config.json; the server
// overrides only its "overwriteKeys" plus groupId / groupName / serverUrl. Used when a content set omits the key.
const DEFAULT_SERVER_OWNED_APP_CONFIG_KEYS = ['uploadToken']

// Improved SP1: these mirror the group doc's config.improvedSync (stamped by /nest/group/create for
// every group created from this release onward) and are always taken from the server-generated
// app-config, never from the content set. See GroupService.applyImprovedSyncToAppConfig.
const IMPROVED_SYNC_APP_CONFIG_KEYS = [
  'syncCompatibilityMode',
  'syncLevel',
  'registrationMode',
  'reusableEntryCode',
  'defaultTrust',
  'defaultDirection'
]

async function getUser1HttpInterface() {
  const body = await axios.post('http://localhost/login', {
    username: process.env.T_USER1,
    password: process.env.T_USER1_PASSWORD
  })
  const token = body['data']['data']['token']
  let http = axios.create({
    headers: {
      authorization: token 
    },
    baseURL: 'http://localhost'
  })
  return http
}

async function createGroup() {
  const http = await getUser1HttpInterface()
  const serverUrl = `${process.env.T_PROTOCOL}://${process.env.T_HOST_NAME}/`
  const groupLabel = process.argv[2]
  const group = (await http.post('/nest/group/create', {label: groupLabel}))['data']
  if (process.argv[3]) {
    const contentSet = process.argv[3].includes('.git')
      ? process.argv[3]
      : `/tangerine/content-sets/${process.argv[3]}`
    const groupId = group._id
    const groupPath = '/tangerine/groups/' + groupId
    const tmpGroupPath = '/.' + groupId
    // A failure from here on leaves a group that exists but is broken: remove it again and fail
    // (owner 2026-11-25, F2).
    try {
    // Get the contents into the temporary group path.
    // No shell: contentSet is caller-supplied, and quoting it did not stop a `"` or `$(...)` inside it
    // (audit run-1 #12). Spaces in local names (e.g. "Teach PCE") are fine as an argv element.
    if (contentSet.includes('.git')) {
      await execFile('git', ['clone', '--', contentSet, tmpGroupPath], { env: { ...process.env, GIT_SSH_COMMAND: 'ssh -i /root/.ssh/id_rsa -o StrictHostKeyChecking=no' } })
    } else {
      await execFile('cp', ['-r', '--', contentSet, tmpGroupPath])
    }
    // Detect if content-set v1 or content-set v2.
    let contentSetVersion 
    if (await fs.exists(`${tmpGroupPath}/app-config.json_example`)) {
      contentSetVersion = 1
    } else if (await fs.exists(`${tmpGroupPath}/client/app-config.defaults.json`)) {
      contentSetVersion = 2 
    } else {
      throw new Error('Could not detect valid content set')
    }
    // Capture the app-config /nest/group/create just generated before the content set replaces the group
    // directory, or the server/env-driven settings are lost.
    let serverAppConfig = {}
    try {
      serverAppConfig = await fs.readJson(`${groupPath}/client/app-config.json`)
    } catch (e) {
      // No pre-existing config (unexpected); fall back to content-set defaults only.
    }
    // The forms.json group create and the modules' groupNew hooks wrote, before the content set's
    // replaces it: the module entries are added back below.
    let createdForms = []
    try {
      createdForms = await fs.readJson(`${groupPath}/client/forms.json`)
    } catch (e) {
      // No forms.json yet: nothing a module added.
    }
    // The content set is copied OVER the folder group create built (never `rm -r` it first: that drops the modules' groupNew output).
    // COPY, do not `mv`: /tangerine/groups is a bind mount, so `mv` is cross-device and fails on a git-backed set.
    if (contentSetVersion === 1) {
      await exec(`mkdir -p ${groupPath}/client`)
      await exec(`mkdir -p ${groupPath}/editor`)
      await exec(`cp -a ${tmpGroupPath}/. ${groupPath}/client/`)
    } else if (contentSetVersion === 2) {
      await exec(`mkdir -p ${groupPath}`)
      await exec(`cp -a ${tmpGroupPath}/. ${groupPath}/`)
    }
    await exec(`rm -rf ${tmpGroupPath}`)
    // The content set's forms.json replaced the one group create wrote: add back the forms the modules
    // installed (owner: only module ones, not the base user-profile/reports entries).
    keepModuleForms(`${groupPath}/client/forms.json`, createdForms)
    // The content set's forms.json was copied verbatim; user-profile is unlisted whatever it says.
    await unlistUserProfileIn(`${groupPath}/client/forms.json`)
    // Set up the app-config.json
    let appConfigPath = `${groupPath}/client/app-config.json`
    let appConfigDefaultsPath
    if (contentSetVersion === 1) {
      appConfigDefaultsPath = `${groupPath}/client/app-config.json_example`
    } else if (contentSetVersion === 2) {
      appConfigDefaultsPath = `${groupPath}/client/app-config.defaults.json`
    }
    // Add translations.
    await exec(`cp /tangerine/translations/*.json ${groupPath}/client/`)
    // Content-set defaults are the base. The content set declares which keys the server owns via
    // "overwriteKeys" (falling back to the default list); those are taken from the server/env-
    // populated config. Identity fields below are always set by the server.
    const finalAppConfig = await fs.readJson(appConfigDefaultsPath)
    const overwriteKeys = Array.isArray(finalAppConfig.overwriteKeys)
      ? finalAppConfig.overwriteKeys
      : DEFAULT_SERVER_OWNED_APP_CONFIG_KEYS
    for (const key of overwriteKeys) {
      if (serverAppConfig[key] !== undefined) {
        finalAppConfig[key] = serverAppConfig[key]
      }
    }
    // Drop the meta key so it does not leak into the runtime app-config.
    delete finalAppConfig.overwriteKeys
    // The improved-sync keys mirror the GROUP DOC (config.improvedSync), not the content set, so they
    // are always server-owned — a content set must not be able to hand a new group legacy sync.
    for (const key of IMPROVED_SYNC_APP_CONFIG_KEYS) {
      if (serverAppConfig[key] !== undefined) {
        finalAppConfig[key] = serverAppConfig[key]
      }
    }
    finalAppConfig.groupId = groupId
    finalAppConfig.groupName = groupLabel
    finalAppConfig.serverUrl = serverUrl
    await fs.writeJson(appConfigPath, finalAppConfig)
    await ensureDefaultReportingConfig(groupPath)
    } catch (e) {
      console.error(`create-group: ${e.message}; removing the half-created group ${groupId}`)
      await exec(`rm -rf ${tmpGroupPath}`).catch(() => {})
      await rollbackGroup(groupId)
      process.exitCode = 1
      return
    }
    console.log(JSON.stringify(group, null, 2))
  }
}

createGroup()