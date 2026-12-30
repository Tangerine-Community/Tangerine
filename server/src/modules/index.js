const path = require('path')
const fs = require('fs')
const util = require('util')
const readDir = util.promisify(require('fs').readdir)
const { manifestsFor, readManifest } = require('./manifest.js')

// Properties of a tangy-digest input that are not figures: its identity, the wording the form
// author wrote, the flags setVariable reads, and the times setResponseTimes already writes.
const DIGEST_NOT_A_COLUMN = new Set([
  'tagName', 'name', 'value', 'label', 'hintText', 'show',
  'hidden', 'skipped', 'disabled', 'required', 'identifier',
  'startTime', 'firstSelectionTime', 'selectionTime'
])

class TangyModules {

  constructor(modulesDir = __dirname) {

    // Resolved from THIS file rather than hardcoded to `/tangerine/...` so the loader works outside the
    // container too -- a spec cannot construct this otherwise, which is how the hookOne bug below
    // survived unnoticed.
    this.modulesDir = modulesDir

    let enabledModules = process.env.T_MODULES
      ? JSON.parse(process.env.T_MODULES.replace(/\'/g,`"`))
      : []
    this.modules = enabledModules.map(moduleName => require(path.join(modulesDir, moduleName, 'index.js')))
    this.enabledModules = enabledModules
    // Each enabled module described by its manifest (folder name is the identity; a module with no
    // manifest.json loads as a legacy stub). Read from disk, never from the required module.
    this.manifests = manifestsFor(enabledModules, modulesDir)

    // lazy load the location lists
    this.locationLists;
  }

  async hook(hookName, data) {
    for (let module of this.modules) {
      if(module.hasOwnProperty('hooks') && module.hooks.hasOwnProperty(hookName)) {
        data = await module.hooks[hookName](data)
      }
    }
    return data;
  }

  /**
   * Broadcast a hook to every installed non-legacy module (boot list plus module folders on disk), for process-global routes.
   * Manifest-less (legacy) modules are skipped; not a substitute for `hook()`, which targets the boot list only.
   */
  async hookAvailable (hookName, data) {
    const seen = new Set(this.enabledModules)
    data = await this.hook(hookName, data)
    for (const dirent of fs.readdirSync(this.modulesDir, { withFileTypes: true })) {
      if (!dirent.isDirectory() || seen.has(dirent.name)) continue
      let module
      try {
        module = this.loadModule(dirent.name)
      } catch (error) {
        // Boot-time. One module that cannot even be required must not take the server down with it.
        console.error(`modules: could not load ${dirent.name} for ${hookName}: ${error.message}`)
        continue
      }
      if (module && module.hooks && module.hooks[hookName]) {
        data = await module.hooks[hookName](data)
      }
    }
    return data
  }

  /**
   * One module folder, loaded on demand, or null (reaches modules a group enabled that the boot list never held).
   * `moduleName` reaches a `require` path so it is validated here, and a manifest is required (legacy folders are refused).
   */
  loadModule(moduleName) {
    if (typeof moduleName !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(moduleName) || moduleName.includes('..')) {
      return null
    }
    if (readManifest(moduleName, this.modulesDir).legacy) return null
    const indexPath = path.join(this.modulesDir, moduleName, 'index.js')
    if (!fs.existsSync(indexPath)) return null
    return require(indexPath)
  }

  // Run ONE module's hook (per-group enable/migrate runs a single module's groupNew, not every
  // module's). Prefers the boot list, then falls back to loading the folder -- see `loadModule`.
  // Returns data unchanged if the module cannot be located or has no such hook (a no-op, not an error).
  async hookOne(moduleName, hookName, data) {
    const idx = this.enabledModules.indexOf(moduleName)
    const module = idx === -1 ? this.loadModule(moduleName) : this.modules[idx]
    if (module && module.hooks && module.hooks[hookName]) {
      data = await module.hooks[hookName](data)
    }
    return data
  }

  /*
   * Sets a variable's output value from the input's metadata and the server reporting config.
   * Markers: 'skipped' (skip-logic), 'hidden' (auto-calculated), 'not required and incomplete', 'undefined'.
   */
  // Response times an input saved beside its value (tangy-form record-response-times), and a timed
  // grid's own start and end, as
  // <prefix>startTime etc.: the columns tangy-eftouch's value object already flattens to.
  setResponseTimes(flatFormResponse, input, prefix) {
    for (const key of ['startTime', 'firstSelectionTime', 'selectionTime', 'endTime']) {
      if (input[key]) this.setVariable(flatFormResponse, input, `${prefix}${key}`, input[key])
    }
  }

  // Every property a tangy-digest input saved, as <prefix><prop> columns, and a plain-object
  // property one level deeper as <prefix><prop>.<key>. Reads the input, never a list of digest
  // property names, so a new figure or a new property needs no exporter change.
  setDigestColumns(flatFormResponse, input, prefix) {
    if (input.tagName !== 'TANGY-DIGEST') return
    for (const [prop, value] of Object.entries(input)) {
      if (DIGEST_NOT_A_COLUMN.has(prop)) continue
      if (value === null || value === undefined || Array.isArray(value)) continue
      if (typeof value === 'object') {
        for (const [key, figure] of Object.entries(value)) {
          this.setVariable(flatFormResponse, input, `${prefix}${prop}.${key}`, figure)
        }
      } else {
        this.setVariable(flatFormResponse, input, `${prefix}${prop}`, value)
      }
    }
  }

  /**
   * Writes the value, label and other list columns of each level of a tangy-location answer. The label comes from
   * the linked list, then from the response, then 'orphaned'. A level with no answer gets no label.
   * @param {object} flatFormResponse the flat response to write to
   * @param {object} input the tangy-location input
   * @param {string} prefix column prefix, ending in a dot
   * @param {object} [locationList] the location list the question is linked to
   */
  setLocationColumns(flatFormResponse, input, prefix, locationList) {
    let children = locationList ? locationList.locations : undefined
    for (const group of input.value) {
      this.setVariable(flatFormResponse, input, `${prefix}${group.level}`, group.value)
      const location = children ? children[group.value] : undefined
      children = location ? location.children : undefined
      if (group.value) {
        const label = (location && location.label) || group.label || 'orphaned'
        this.setVariable(flatFormResponse, input, `${prefix}${group.level}_label`, label)
      }
      for (const keyName in location) {
        if (['descendantsCount', 'children', 'parent', 'id', 'label'].includes(keyName)) continue
        this.setVariable(flatFormResponse, input, `${prefix}${group.level}_${keyName}`, location[keyName])
      }
    }
  }

  setVariable(flatFormResponse, input, key, value) {

    if (value === undefined && process.env.T_REPORTING_MARK_UNDEFINED_WITH !== "ORIGINAL_VALUE") {
      value = process.env.T_REPORTING_MARK_UNDEFINED_WITH
    }

    if (input.skipped) {
      flatFormResponse[key] = process.env.T_REPORTING_MARK_SKIPPED_WITH
    } else if (input.hidden && process.env.T_REPORTING_MARK_DISABLED_OR_HIDDEN_WITH !== "ORIGINAL_VALUE") {
      // The name for the variable T_REPORTING_MARK_DISABLED_OR_HIDDEN_WITH is misleading
      // DO NOT ADD 'input.disabled' to the else if statement above
      flatFormResponse[key] = process.env.T_REPORTING_MARK_DISABLED_OR_HIDDEN_WITH
    } else if (!input.required && value == '') {
      flatFormResponse[key] = process.env.T_REPORTING_MARK_OPTIONAL_NO_ANSWER_WITH
    } else {
      flatFormResponse[key] = value
    }
  }

  // Memoised PER GROUP: one process exports many groups. `locationLists` set to null (roster
  // location-store bustCache) clears every group.
  async getLocationLists(groupId) {
    this.locationLists = this.locationLists || {}
    if (!this.locationLists[groupId]) {
      this.locationLists[groupId] = await this.initLocationLists(groupId)
    }
    return this.locationLists[groupId]
  }

  async getLocationListsByLocationSrc(groupId, locationSrc) {
    const lists = await this.getLocationLists(groupId)
    return lists.find(locationList => locationSrc == path.parse(locationList.path).base)
  }

  async initLocationLists(groupId) {
    const fileMetadata = []

    function getFileMetadata(fullPath, filePath) {    
      const fileContents = fs.readFileSync(fullPath, "utf8")
      const fileData = JSON.parse(fileContents)

      // if it has locationsLevels and locations, it is probably a location list file
      if (!!fileData.locationsLevels && !!fileData.locations) {
        const locationName = fileData.name ? fileData.name : path.parse(filePath).name
        const fileId = fileData.id ? fileData.id : locationName
        return {
          id: fileId,
          name: locationName,
          path: filePath,
          ...fileData
        }
      }
    
    }

    const groupDir = `/tangerine/client/content/groups/${groupId}`
    const locationListFilePath = 'location-list.json'
    const locationListFullPath = path.join(groupDir, locationListFilePath)
    if (fs.existsSync(locationListFullPath)) {
      const metadata = getFileMetadata(locationListFullPath, locationListFilePath)
      if (metadata) {
        fileMetadata.push(metadata)
      }
    }

    const locationsDir = path.join(groupDir, 'locations')
    if (fs.existsSync(locationsDir)) {
      const list = await readDir(locationsDir, {withFileTypes: true})
      if (list && list.length > 0) {
        for (let dirent of list) {
          const fileName = dirent.name
          if (path.extname(fileName) == ".json") {
            const fullPath = path.join(locationsDir, fileName)
            const filePath = `locations/${fileName}`
            const metadata = getFileMetadata(fullPath, filePath)
            if (metadata) {
              fileMetadata.push(metadata)
            }
          }
        }
      }
    }
    return fileMetadata
  }

}

module.exports = function(modulesDir) {
  return new TangyModules(modulesDir)
}