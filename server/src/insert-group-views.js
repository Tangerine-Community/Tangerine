const log = require('tangy-log').log
const clog = require('tangy-log').clog
const views = require(`./group-views.js`)
const dbConnection = require('./db')
const { sameViews } = require('./util/same-view-code.js')

/**
 * Insert views into a database. A view whose code is already there is not written again.
 * @param {string} databaseName - The name of the database to insert the views into.
 * @param {function(string, string): Promise} [afterWrite] - Called with the database and view name after each write, and awaited.
 * @returns {Promise<{written: number, unchanged: number, failed: number}>}
 * 
 * The params object is used to pass parameters to the views. The evalFunctionWithParams function is used to replace the parameters in the views with the values in the params object. Note, the functions shown in the fauxton will have the parameters replaced with the values in the params object.
 */
const params = {
  T_USER_SHORT_CODE_LENGTH: process.env.T_USER_SHORT_CODE_LENGTH || 6
}

module.exports = async function insertGroupViews(databaseName, afterWrite = async () => {}) {
  const result = { written: 0, unchanged: 0, failed: 0 }
  let db = new dbConnection(databaseName)
  let designDoc = {}
  for (let prop in views) {
    const view = views[prop]
    if (view.database) {
      db = new dbConnection(`${databaseName}-${view.database}`)
    }
    // Views may just be a map function, else they are an object with a map and a reduce.
    if (typeof view === 'function') {
      designDoc = {
        _id: `_design/${prop}`,
        views: {
          [prop]: {
            map: evalFunctionWithParams(view)
          }
        }
      }
    } else {
      designDoc = {
        _id: `_design/${prop}`,
        views: {
          [prop]: {
            ...view.map ? { map: evalFunctionWithParams(view.map) } : {},
            ...view.reduce ? {reduce: evalFunctionWithParams(view.reduce) } : {}
          }
        }
      }
    }
    try {
      const existingDesignDoc = await db.get(`_design/${prop}`).catch(error => {
        if (error.status === 404) { return null }
        throw error
      })
      if (existingDesignDoc && sameViews(existingDesignDoc.views, designDoc.views)) {
        result.unchanged++
      } else {
        if (existingDesignDoc) { designDoc._rev = existingDesignDoc._rev }
        await db.post(designDoc)
        result.written++
        log.info(`group view ${prop} inserted into ${db.name}`)
        await afterWrite(view.database ? `${databaseName}-${view.database}` : databaseName, prop)
      }
    } catch (error) {
      result.failed++
      log.error(error)
    }
    // Set the database object back to default.
    if (view.database) {
      db = new dbConnection(databaseName)
    }
  }
  return result

  function evalFunctionWithParams(view) {
    return view.toString().replace('T_USER_SHORT_CODE_LENGTH', params.T_USER_SHORT_CODE_LENGTH)
  }
}
