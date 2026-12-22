const DB = require('../db.js')
const CSV_DATASETS = new DB('csv_datasets')
const clog = require('tangy-log').clog
const log = require('tangy-log').log
const { isSafeCallerDocId } = require('../util/safe-names.js')
const sanitize = require('sanitize-filename');
const util = require('util')
// execFile with an argument array, never a command string: `sanitize-filename` guards a
// FILENAME and leaves `;`, `&&`, backticks and `$( )` alone, because none of them are illegal
// in a filename. See releases.js and security/no-shell-interpolation.spec.js.
const execFile = util.promisify(require('child_process').execFile)
const fs = require('fs-extra')
const axios = require('axios')
const tangyModules = require('../modules/index.js')()
const generateCsvDataSets = require('../scripts/generate-csv-data-sets/generate-csv-data-sets.js')
const { isGroupMember } = require('../middleware/permitted.js')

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

const generateCSV = async (req, res) => {
  const groupId = sanitize(req.params.groupId)
  const formId = sanitize(req.params.formId)
  let sanitizedExtension = ''
  if (req.originalUrl.includes('-sanitized')) {
    sanitizedExtension = '-sanitized'
  }
  let dbName = `${groupId}-reporting${sanitizedExtension}`;
  let forms = await fs.readJson(`/tangerine/client/content/groups/${groupId}/forms.json`)
  if(tangyModules.enabledModules.includes('case')){
    const appendedForms = [
      {id: 'participant',title:'Participant'},
      {id: 'event-form',title:'Event Form'},
      {id: 'case-event',title: 'Case Event'}];
      forms = [...forms, ...appendedForms]
  }
  const formInfo = forms.find(formInfo => formInfo.id === formId)
  const title = formInfo.title.replace(/[&\/\\#,+()$~%.'":*?<>^{}_ ]+/g, '_')
  // this.group = await this.groupsService.getGroupInfo(groupId);
  const http = await getUser1HttpInterface()
  const group = (await http.get(`/nest/group/read/${groupId}`)).data
  const groupLabel = group.label.replace(/[&\/\\#,+()$~%.'":*?<>^{}_ ]+/g, '_')
  const options = {
    replacement: '_'
  }
  const groupFormname = sanitize(groupLabel + '-' + title, options)
  const fileName = `${groupFormname}${sanitizedExtension}-${Date.now()}.csv`.replace(/[&\/\\#,+()$~%.'":*?<>^{}_ ]+/g, '_')
  let outputPath = `/csv/${fileName.replace(/[&\/\\#,+()$~%.'":*?<>^{}_ ]+/g, '_')}`
  const batchSize = (process.env.T_CSV_BATCH_SIZE) ? process.env.T_CSV_BATCH_SIZE : 5
  // console.log("req.originalUrl " + req.originalUrl + " outputPath: " + outputPath + " dbName: " + dbName);

  const sleepTimeBetweenBatches = 0
  const args = [dbName, formId, outputPath, String(batchSize), String(sleepTimeBetweenBatches)]
  if (req.params.year && req.params.month) {
    args.push(sanitize(req.params.year), sanitize(req.params.month))
  }
  const stateFileName = fileName.replace('.csv', '.state.json')
  // Recorded before the generator starts: the /csv download gate admits only files a csv_datasets
  // doc lists, and the editor polls the state file straight away (audit run-1 #18).
  await CSV_DATASETS.post({ type: 'csv', groupId, files: [fileName, stateFileName], dateCreated: Date.now() })
  log.info(`generating csv start: ${dbName} ${formId} -> ${outputPath}`)
  execFile('./bin.js', args, { cwd: '/tangerine/server/src/scripts/generate-csv/' }).then(status => {
    log.info(`generate csv done: ${JSON.stringify(status)}`)
  }).catch(error => {
    log.error(error)
  })
  res.send({
    stateUrl: `/csv/${stateFileName}`,
    downloadUrl: `/csv/${fileName}`
  })
}

const generateCSVDataSet = async (req, res) => {
  const groupId = sanitize(req.params.groupId)
  // A list of formIds will be too long for sanitize's limit of 256 bytes so we split, map with sanitize, and join.
  const formIds = req.body.formIds.split(',').map(formId => formId).join(',')
  const {selectedYear, selectedMonth, description} = req.body
  const http = await getUser1HttpInterface()
  const group = (await http.get(`/nest/group/read/${groupId}`)).data
  const groupLabel = group.label.replace(/[&\/\\#,+()$~%.'":*?<>{}]/g, '')
  const options = {
    replacement: '_'
  }
  const fileName = `${sanitize(groupLabel, options)}-${Date.now()}.zip`.replace(/[&\/\\#,+()$~%'":*?<>^{}_ ]+/g, '_')
  let outputPath = `/csv/${fileName.replace(/[&\/\\#,+()$~%'":*?<>^{}_ ]+/g, '_')}`
  const args = [
    groupId,
    formIds,
    outputPath,
    selectedYear === '*' ? '*' : sanitize(selectedYear),
    selectedMonth === '*' ? '*' : sanitize(selectedMonth)
  ]
  // `'*'` used to be quoted so the SHELL would not glob it. With an argument array there is no shell
  // and no globbing, so the quotes go and the script receives the star it expects.
  if (req.originalUrl.includes('-sanitized')) { args.push('--sanitized') }
  const stateFileName = fileName.replace('.zip', '.state.json')
  const stateUrl = `/csv/${stateFileName}`
  const downloadUrl = `/csv/${fileName}`
  // Saved BEFORE the generator starts: the generator adds each per-form CSV to this doc's `files`
  // as it creates it, and the /csv download gate admits only files listed there (audit run-1 #18).
  const csvDataSetInfo = await CSV_DATASETS.post({
    groupId,
    formIds,
    fileName,
    files: [fileName, stateFileName],
    stateUrl,
    downloadUrl,
    description,
    year: selectedYear,
    month: selectedMonth,
    dateCreated: Date.now()
  })
  log.info(`generating csv start: ${groupId} ${formIds} -> ${outputPath}`)
  execFile('./bin.js', args, { cwd: '/tangerine/server/src/scripts/generate-csv-data-set/' }).then(status => {
    log.info(`generate csv done: ${JSON.stringify(status)} ${outputPath}`)
  }).catch(error => {
    log.error(error)
  })
  res.send({
    id: csvDataSetInfo.id,
    stateUrl,
    downloadUrl
  })
}

const generateCSVDataSetsRoute = async (req, res) => {
  const datasetsId = req.params.datasetsId
  const sharedCsvTemplateId = req.params.sharedCsvTemplateId || undefined
  if (!isSafeCallerDocId(datasetsId) || (sharedCsvTemplateId !== undefined && !isSafeCallerDocId(sharedCsvTemplateId))) {
    return res.status(400).send({ error: 'invalid_dataset_name' })
  }
  // Do not await, let it run in the background.
  generateCsvDataSets(datasetsId, sharedCsvTemplateId).catch(error => log.error(error))
  const stateUrl = `/csv/${datasetsId}.json`
  const downloadUrl = `/csv/${datasetsId}.zip`
  res.send({
    stateUrl,
    downloadUrl
  })
}

const listCSVDataSets = async (req, res) => {
  try {
    const groupId = req.params.groupId
    const pageIndex = parseInt(req.params.pageIndex)
    const pageSize = parseInt(req.params.pageSize) || 5
    // Single-form (`type: 'csv'`) and all-groups docs share this database for the /csv download
    // gate; they are not datasets. Every dataset doc has no `type`.
    const selector = { groupId, type: { $exists: false } }
    await CSV_DATASETS.createIndex({ index: { fields: ['groupId', 'dateCreated'] } })
    // Iterate over the query to find out total number of docs given selector. Note, this was done without paging before but incorrectly always returned 25. Bug never found but paging is better for memory anyways, but ultimately not sure this will scale well, we may have to drop support for knowing the total number of docs.
    let numberOfDatasets = 0
    let moreDatasets = true
    let page = 0
    while (moreDatasets) {
      const result = await CSV_DATASETS.find({ selector, skip: pageSize * page, limit: pageSize })
      numberOfDatasets = numberOfDatasets + result.docs.length
      moreDatasets = result.docs.length > 0 ? true : false
      page++
    }
    const result = await CSV_DATASETS.find({ selector, sort: [{ dateCreated: 'desc' }], skip:pageIndex*pageSize,limit: pageSize })
    const datasets = []
    for (let doc of result.docs) {
      const dataset = await getDataset(doc._id)
      datasets.push(dataset)
    }
    res.send({
      numberOfDatasets,
      datasets
    })
  } catch (error) {
    console.log(error)
  }
}

const getDataset = async (datasetId) => {
  
  const result = await CSV_DATASETS.get(datasetId)
  const http = await getUser1HttpInterface()
  let state = {}
  let complete = false;
  let fileExists = false;
  let stateExists = false
  let excludePii = false
  let stateUrl = encodeURI(result.stateUrl)
  let response
  try {
    response = await http.get(stateUrl)
  } catch (error) {
    // A 404 just means the async generator hasn't written the state file yet; the
    // editor polls until it appears, so treat it as "not ready" without any noise.
    if (error.response && error.response.status === 404) {
      // not ready yet; leave response undefined (status becomes In progress / File removed)
    } else {
      // The state file is always local (/csv/). Older datasets stored an absolute
      // external stateUrl (T_PROTOCOL://T_HOST_NAME/csv/...); fetching that from inside
      // the container can fail on a self-signed cert or an unroutable host. Retry on localhost.
      try {
        const url = new URL(stateUrl, 'http://localhost');
        url.hostname = 'localhost';
        url.protocol = 'http'
        url.port = 80
        stateUrl = url.href
        console.log("Retrying CSV state at: " + stateUrl)
        response = await http.get(stateUrl)
      } catch (error) {
        if (!(error.response && error.response.status === 404)) {
          console.log('Error fetching CSV state: ' + (error.message || error.code))
        }
      }
    }
  }
  if (response) {
    stateExists = true
    complete = response.data.complete
    state = response.data
    // Old state files used to have an includePii property that implied the reverse meaning of what it sounds, was actually excludePii.
    // Find which property this has and set excludePii accordingly.
    excludePii = state.hasOwnProperty('excludePii')
      ? state.excludePii
      : state.hasOwnProperty('includePii')
        ? state.includePii
        : undefined
  }
  
  fileExists = await fs.pathExists(`/csv/${result.fileName}`)
  
  const csvDataSet = {
    id: datasetId,
    // Carried through so the detail route can ask the membership question: it has no group in its
    // URL, and this document is the only place the group is recorded.
    groupId: result.groupId,
    state,
    fileExists, 
    stateExists,
    excludePii,
    description: result.description,
    month: result.month,
    year: result.year,
    // Normalize to a relative path so the download resolves same-origin, even for
    // older datasets that stored an absolute (and possibly unreachable) host.
    downloadUrl: result.downloadUrl ? new URL(result.downloadUrl, 'http://localhost').pathname : result.downloadUrl,
    fileName: result.fileName,
    dateCreated: result.dateCreated,
    // Relative so per-file download links resolve against whatever origin the editor
    // is served from (avoids hardcoding T_HOST_NAME / self-signed-cert host).
    baseUrl: ''
  }
  if (csvDataSet.state.complete && csvDataSet.fileExists) {
    csvDataSet.status = 'Available'
  } else if ((csvDataSet.state.complete && !csvDataSet.fileExists) || !csvDataSet.stateExists) {
    csvDataSet.status = 'File removed'
  } else if (
    (!csvDataSet.state.complete && (Date.now() - csvDataSet.state.updatedOn) > (1000 * 60 * 5)) ||
    (!csvDataSet.state.complete && !csvDataSet.state.updatedOn)
  ) {
    csvDataSet.status = 'Stopped'
  } else {
    csvDataSet.status = 'In progress'
  }
  return csvDataSet
}

const getDatasetDetail = async (req, res) => {
  const { datasetId } = req.params
  const dataset = await getDataset(datasetId)
  // No group in the URL, so the group-route guard cannot see this route; ask the membership question here using the group in the document.
  if (!isGroupMember(req.user, dataset && dataset.groupId)) {
    return res.status(403).send(`Access Denied at ${req.url}`)
  }
  res.send(dataset)
}

module.exports = {
  generateCSV,
  generateCSVDataSet,
  getDatasetDetail,
  generateCSVDataSetsRoute,
  listCSVDataSets
}