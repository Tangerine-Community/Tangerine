const util = require('util');
const axios = require('axios')
const fs = require('fs-extra')
const appendFile = util.promisify(fs.appendFile);
const CSV = require('comma-separated-values')
const { csvSafe } = require('../../util/csv-safe.js')
const dbDefaults = require('../../db-defaults.js')

// Pages by last doc id, never skip (quadratic). The page starts AT lastDocId and drops that row,
// so a deleted lastDocId cannot cost the next row.
async function getData(dbName, formId, lastDocId, batchSize, year, month) {
  const key = JSON.stringify((year && month) ? `${formId}_${year}_${month}` : formId)
  const target = `${dbDefaults.prefix}/${dbName}/_design/tangy-reporting/_view/resultsByGroupFormId`
  const params = { startkey: key, endkey: key, include_docs: true, limit: batchSize + 1 }
  if (lastDocId) params.startkey_docid = lastDocId
  const response = await axios.get(target, { params })
  return response.data.rows.filter(row => row.id !== lastDocId).slice(0, batchSize).map(row => row.doc)
}

function handleCSVReplacementAndDisabledFields(doc, header, value, csvReplacementCharacters, outputDisabledFieldsToCSV=false) {
  // Handle csv-safe character replacement and disabled fields
  if (Array.isArray(value)) {
    return ''
  }
  if (typeof value === 'string') {
    if (csvReplacementCharacters) {
      csvReplacementCharacters.forEach(expression => {
        const search = expression["search"];
        const replace = expression["replace"];
        if (search && replace) {
          const re = new RegExp(search, 'g')
          try {
            value = value.replace(re, replace)
          } catch (e) {
            console.log("ERROR! re: " + re + " replace: " + replace + " value: " + value + " Error: " + e)
          }
        }
      })
    }
  }
  if (typeof header === 'string' && header.split('.').length === 3) {
    const itemId = header.split('.')[1]
    if (itemId && doc[`${itemId}_disabled`] === 'true') {
      if (outputDisabledFieldsToCSV) {
        return value
      } else {
        return process.env.T_REPORTING_MARK_SKIPPED_WITH
      }
    } else {
      if (value === undefined) {
        return process.env.T_REPORTING_MARK_UNDEFINED_WITH
      } else {
        return value
      }
    }
  } else {
    if (value === undefined) {
      return process.env.T_REPORTING_MARK_UNDEFINED_WITH
    } else {
      return value
    }
  }
}

/**
 * The columns of an export. With a template, only its columns, so `_id` appears only if the template has it.
 * @param {{key: string, header: string}[]} columnHeaders all columns of the form
 * @param {string[]} templateHeaders headers of the Spreadsheet Template, empty when there is none
 * @returns {{headers: string[], headersKeys: string[], omitId: boolean}} `omitId`: no extra leading `_id` in rows
 */
function exportColumns (columnHeaders, templateHeaders) {
  const omitId = templateHeaders.length > 0
  const columns = omitId ? columnHeaders.filter(column => templateHeaders.includes(column.header)) : columnHeaders
  const headers = columns.map(column => column.header)
  return { headers: omitId ? headers : ['_id', ...headers], headersKeys: columns.map(column => column.key), omitId }
}

async function runBatch(state) {
  const docs = await getData(state.dbName, state.formId, state.lastDocId, state.batchSize, state.year, state.month)
  let outputDisabledFieldsToCSV = state.groupConfigurationDoc? state.groupConfigurationDoc["outputDisabledFieldsToCSV"] : false
  let csvReplacementCharacters = state.groupConfigurationDoc? state.groupConfigurationDoc["csvReplacementCharacters"] : false
  if (docs.length === 0) {
    state.complete = true
  } else {
    // Order each datum's properties by the headers for consistent columns.
    const rows = []
    const leadingId = doc => state.omitId ? [] : [doc._id]
      docs.forEach(doc => {
        // Teach docs normally have no list (the worker explodes them); the Array.isArray guards
        // keep legacy nested-list docs fanning out here.
        if (doc.type === 'attendance' && Array.isArray(doc.attendanceList)) {
          doc.attendanceList.forEach(listItem => {
            let row = ([...leadingId(doc), ...state.headersKeys.map(header => {
              if (listItem[header]) {
                return listItem[header];
              } else {
                let value = doc[header];
                return handleCSVReplacementAndDisabledFields(doc, header, value, csvReplacementCharacters, outputDisabledFieldsToCSV);
              }
            })])
            rows.push(row)
          })
        } else if (doc.type === 'scores' && Array.isArray(doc.scoreList)) {
          doc.scoreList.forEach(listItem => {
            let row = ([...leadingId(doc), ...state.headersKeys.map(header => {
              if (listItem[header]) {
                return listItem[header];
              } else {
                let value = doc[header];
                return handleCSVReplacementAndDisabledFields(doc, header, value, csvReplacementCharacters, outputDisabledFieldsToCSV);
              }
            })])
            rows.push(row)
          })
        } else if (doc.type === 'behavior' && Array.isArray(doc.studentBehaviorList)) {
          doc.studentBehaviorList.forEach(listItem => {
            let row = ([...leadingId(doc), ...state.headersKeys.map(header => {
              if (listItem[header]) {
                return listItem[header];
              } else {
                let value = doc[header];
                return handleCSVReplacementAndDisabledFields(doc, header, value, csvReplacementCharacters, outputDisabledFieldsToCSV);
              }
            })])
            rows.push(row)
          })
        } else {
          let row = [...leadingId(doc),
            ...state.headersKeys.map(header => {
              let value = doc[header];
                return handleCSVReplacementAndDisabledFields(doc, header, value, csvReplacementCharacters, outputDisabledFieldsToCSV);
            })
          ]
          rows.push(row)
        }
      })

      const output = `\n${rows.map(row => new CSV([row.map(csvSafe)]).encode()).join('\n')}`
      await appendFile(state.outputPath, output)
      // skip is now only a progress count; the editor reads a falsy skip as "nothing to download".
      state.skip = state.skip + docs.length
      state.lastDocId = docs[docs.length - 1]._id
  }
  return state
}

module.exports = { runBatch, exportColumns }
