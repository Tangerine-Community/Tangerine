/**
 * integration: cross-group aggregation digests. Holds no credentials; makes the destination (coach) group
 * able to receive a digest. `type: 'extension'`, not `'worker'`: token minting is not built yet.
 * Logic lives in `services/install.js`; this file is only fs and database wiring.
 */

const fs = require('fs-extra')
const { writeFormsList } = require('../../forms/forms-list.js')
const log = require('tangy-log').log
const DB = require('../../db.js')
const { createServerOnlyGroupDatabase } = require('../../create-group-database.js')
const routes = require('./routes.js')

const {
  installDigestForm,
  installPipelineMarker,
  flattenLocationList,
  updateMarkerLocations,
  planScriptInstall
} = require('./services/install.js')

const MODULE_DIR = '/tangerine/server/src/modules/integration'

module.exports = {
  name: 'integration',
  hooks: {

    declareAppRoutes: function (data) {
      return new Promise((resolve) => {
        try {
          routes.register(data.app, { instanceModules: (data.tangyModules && data.tangyModules.enabledModules) || [] })
          log.info('integration: routes declared at /api/:group/integration')
        } catch (error) {
          // Loud. A module that silently fails to mount its routes is a feature that is simply absent.
          log.error(`integration: failed to declare routes: ${error.message}`)
        }
        resolve(data)
      })
    },

    groupNew: function (data) {
      return new Promise(async (resolve) => {
        // `enableModuleForGroup` runs install by calling groupNew through `hookOne` with an EMPTY
        // appConfig -- a known gap in the substrate. Neither branch below reads appConfig; both write
        // a file and a document. Keep it that way.
        const { groupName } = data

        try {
          // Copy the form definition alone, not the module directory: the group client dir is shipped
          // to every device, so the module's index.js, manifest and container scripts must never land in it.
          await fs.copy(`${MODULE_DIR}/integration-digest/`, `/tangerine/groups/${groupName}/client/integration-digest/`)

          const entry = (await fs.readJson(`${MODULE_DIR}/forms.json`))[0]
          const formsPath = `/tangerine/client/content/groups/${groupName}/forms.json`
          const { forms, outcome } = installDigestForm(await fs.readJson(formsPath), entry)
          if (outcome !== 'unchanged') {
            writeFormsList(formsPath, forms)
          }
          log.info(`integration: digest form ${outcome} on ${groupName}`)
        } catch (error) {
          // Loud, but not fatal to group creation: the form entry heals on the next enable.
          log.error(`integration: could not register the digest form on ${groupName}: ${error.message}`)
        }

        try {
          // The form input, in its own try (a failure must not skip the definitions database; each heals on next enable).
          // `alternative-scripts.js` is loaded by tablet and editor, so one plain-ESM copy serves both.
          const clientDir = `/tangerine/groups/${groupName}/client`
          const scriptsPath = `${clientDir}/alternative-scripts.js`

          await fs.copy(`${MODULE_DIR}/client/`, `${clientDir}/modules/`)

          const existing = await fs.pathExists(scriptsPath)
            ? await fs.readFile(scriptsPath, 'utf8')
            : null
          const moduleFiles = (await fs.readdir(`${clientDir}/modules/`)).filter(f => f.endsWith('.js'))
          const plan = planScriptInstall({ existing, moduleFiles })

          // Rescue the group's own file BEFORE the manifest replaces it, so a crash between the two
          // leaves the original in place rather than nothing. `plan.manifest` already imports it.
          if (plan.preserve) {
            await fs.writeFile(`${clientDir}/modules/${plan.preserve.name}`, plan.preserve.content, 'utf8')
            log.info(`integration: preserved the existing alternative-scripts.js on ${groupName} as ${plan.preserve.name}`)
          }

          if (existing !== plan.manifest) {
            await fs.writeFile(scriptsPath, plan.manifest, 'utf8')
            log.info(`integration: form input installed on ${groupName} (${moduleFiles.length} module script(s))`)
          }
        } catch (error) {
          log.error(`integration: could not install the form input on ${groupName}: ${error.message}`)
        }

        try {
          // The pipeline definitions database: server-only (`_admin`, never replicated to a device).
          // The worker reads its pipeline list from here; without it pre-flight refuses `no-enabled-pipeline`.
          await createServerOnlyGroupDatabase(groupName, '-integration')
          log.info(`integration: definitions database ready for ${groupName}`)
        } catch (error) {
          log.error(`integration: could not create the definitions database for ${groupName}: ${error.message}`)
        }

        try {
          // Separate try, per the roster precedent: the form entry failing must not skip the marker,
          // and vice versa. They are independent and each heals on its own.
          const db = new DB(groupName)
          const now = new Date().toISOString()
          const { outcome } = await installPipelineMarker(db, { groupId: groupName, now })
          log.info(`integration: pipeline marker ${outcome} on ${groupName}`)

          // The worker's pre-flight refuses to emit a node id that is not on THIS group's location
          // list, and it cannot read that file from its own container. Snapshot it onto the marker,
          // which the worker already reads with the credential it already holds.
          const listPath = `/tangerine/client/content/groups/${groupName}/location-list.json`
          if (await fs.pathExists(listPath)) {
            const locations = flattenLocationList(await fs.readJson(listPath))
            const stamped = await updateMarkerLocations(db, { locations, now })
            log.info(`integration: location snapshot ${stamped.outcome} on ${groupName} (${locations.levels.join('/')})`)
          } else {
            log.warn(`integration: ${groupName} has no location-list.json; the worker pre-flight will refuse to run`)
          }
        } catch (error) {
          log.error(`integration: could not install the pipeline marker on ${groupName}: ${error.message}`)
        }

        resolve(data)
      })
    }

  }
}
