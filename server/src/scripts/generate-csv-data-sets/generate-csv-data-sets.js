const util = require('util');
const axios = require('axios')
const execFile = util.promisify(require('child_process').execFile)
const { isSafeCallerDocId } = require('../../util/safe-names.js')
const fs = require('fs-extra');
const generateCsvDataSet = require('../generate-csv-data-set/generate-csv-data-set');
const groupsList = require('../../groups-list.js');
const writeFile = util.promisify(fs.writeFile);
const log = require('tangy-log').log
const path = require('path')
const { CSV_DATASETS } = require('../../util/csv-files.js')

const writeState = async function (state) {
  await writeFile(state.statePath, JSON.stringify(state, null, 2))
}

async function getGroupIds(sharedCsvTemplateId) {
  let groupIds = []
  const groups = await groupsList()
  for (const groupId of groups) {
    if (sharedCsvTemplateId) {
      // only include csvs for groups that have the shared csv template
      const url = `${process.env.T_COUCHDB_ENDPOINT}/${groupId}-csv-templates/${sharedCsvTemplateId}`
      try {
        const response = await axios.head(url)
        if (response && response.status == 200) {
          groupIds.push({id: groupId})
        }
      } catch (e) {
        log.warn(`Did not find csv template with id ${sharedCsvTemplateId} in ${groupId}`)
      }
    } else {
      groupIds.push({id: groupId})
    }
  }
  return groupIds
}

async function generateCsvDataSets(filename, sharedCsvTemplateId) {
  // Both names reach a file path and the template id reaches an admin CouchDB URL (audit run-1 #16).
  if (!isSafeCallerDocId(filename) || (sharedCsvTemplateId !== undefined && !isSafeCallerDocId(sharedCsvTemplateId))) {
    throw new Error('invalid dataset name or shared csv template id')
  }
  const groupIds = await getGroupIds(sharedCsvTemplateId)
  if (groupIds.length == 0) {
    log.error(`No groups found for csv generation for ${filename} ${sharedCsvTemplateId}`)
    return;
  }
  const state = {
    groups: groupIds,
    complete: false,
    startTime: new Date().toISOString(),
    outputPath: `/csv/${filename}.zip`,
    statePath: `/csv/${filename}.json`
  }
  // Fetch all form IDs for each group.
  for (let group of state.groups) {
    group.formIds =  (await fs.readJson(`/tangerine/client/content/groups/${group.id}/forms.json`)).map(
      form => sharedCsvTemplateId ? `${form.id}:${sharedCsvTemplateId}` : form.id
    )
    group.outputPath = `/csv/csv-data-sets-${filename}-${group.id}.zip`
    group.complete = false
  }
  // Recorded before generating: the /csv download gate admits only files a csv_datasets doc lists,
  // and an allGroups doc only to T_USER1 (audit run-1 #18). Each group's per-form CSVs are added to
  // this doc by generate-csv-data-set, which finds it by the group zip's name.
  await CSV_DATASETS.post({
    type: 'csv-all-groups',
    allGroups: true,
    files: [
      path.basename(state.outputPath), path.basename(state.statePath),
      ...state.groups.flatMap(group => [path.basename(group.outputPath), path.basename(group.outputPath).replace('.zip', '.state.json')])
    ],
    dateCreated: Date.now()
  })
  for (let group of state.groups) {
    await writeState(state)
    await generateCsvDataSet(group.id, group.formIds, group.outputPath, '*', '*', false, true, true)
    group.complete = true
    await writeState(state)
  }
  await execFile('zip', [state.outputPath, ...state.groups.map(group => group.outputPath.replace('.json', '.zip'))])
  state.complete = true
  await writeState(state)
}

module.exports = generateCsvDataSets