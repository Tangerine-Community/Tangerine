// A background recording resumed more often than this is not a real recording.
const MAX_RECORDING_PARTS = 100
const DB = require('../../db.js')
const teachFlatten = require('../../reporting-teach-flatten')
const log = require('tangy-log').log
const clog = require('tangy-log').clog
const groupReportingViews = require(`./views.js`)
const { exportDatetime } = require('../../util/export-date.js')
const path = require('path')
const identifiers = require('../../reporting-identifiers.js')
const tangyModules = require('../index.js')()
const createGroupDatabase = require('../../create-group-database.js')
const groupsList = require('../../groups-list.js')
const { isNotFound } = require('../../util/couch-docs.js')

async function insertGroupReportingViews(groupName) {
  let designDoc = Object.assign({}, groupReportingViews)
  let groupDb = new DB(`${groupName}-reporting`)
  try {
    let status = await groupDb.post(designDoc)
    log.info(`group reporting views inserted into ${groupName}-reporting`)
  } catch (error) {
    log.error(error)
  }

  // sanitized
  groupDb = new DB(`${groupName}-reporting-sanitized`)
  try {
    let status = await groupDb.post(designDoc)
    log.info(`group reporting views inserted into ${groupName}-reporting-sanitized`)
  } catch (error) {
    log.error(error)
  }
}

module.exports = {
  name: 'csv',
  hooks: {
    enable: async function() {
      const groups = await groupsList()
      for (groupId of groups) {
        await createGroupDatabase(groupId, '-reporting')
        await createGroupDatabase(groupId, '-reporting-sanitized')
      }
    },
    clearReportingCache: async function(data) {
      const { groupNames } = data
      for (let groupName of groupNames) {
        let db = DB(`${groupName}-reporting`)
        await db.destroy()
        db = DB(`${groupName}-reporting-sanitized`)
        await db.destroy()
        await createGroupDatabase(groupName, '-reporting')
        await createGroupDatabase(groupName, '-reporting-sanitized')
        await insertGroupReportingViews(groupName)
      }
      return data
    },
    reportingOutputs: function(data) {
      return new Promise(async (resolve, reject) => {
        try {
          const {doc, sourceDb} = data
          const groupId = sourceDb.name
          // console.log(doc.type)
          // @TODO Rename `-reporting` to `-csv`.
          const REPORTING_DB = new DB(`${sourceDb.name}-reporting`);
          // @TODO Rename `-reporting` to `-csv-sanitized`.
          const SANITIZED_DB = new DB(`${sourceDb.name}-reporting-sanitized`);
          
          if (doc.type !== 'issue') {
            let flatResponse = await generateFlatResponse(doc, false, groupId);
            // Process the flatResponse
            let processedResult = flatResponse;
            // Don't add user-profile to the user-profile
            if (processedResult.formId !== 'user-profile') {
              processedResult = await attachUserProfile(processedResult, REPORTING_DB, sourceDb)
            }

            const teachListName = teachFlatten.getTeachListName(processedResult.type)
            if (teachListName && Array.isArray(processedResult[teachListName])) {
              // Teach register: explode into per-student docs (export-ready). Each child is fully
              // joined with sr_ columns; the CSV serializer just reads them. Delete the register's
              // prior children first so a student later removed from the register doesn't orphan.
              const children = await explodeTeachRegister(processedResult, teachListName, sourceDb, groupId, false)
              await deleteReportingChildren(REPORTING_DB, processedResult._id)
              for (const child of children) {
                await saveFormInfo(child, REPORTING_DB);
                await saveFlatFormResponse(child, REPORTING_DB);
              }
              await REPORTING_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})

              // Sanitized pass: same explode but WITHOUT descriptive PII (only FKs + measurements).
              const sanitizedFlat = await generateFlatResponse(doc, true, groupId);
              const sanitizedChildren = await explodeTeachRegister(sanitizedFlat, teachListName, sourceDb, groupId, true)
              await deleteReportingChildren(SANITIZED_DB, sanitizedFlat._id)
              for (const child of sanitizedChildren) {
                await saveFormInfo(child, SANITIZED_DB);
                await saveFlatFormResponse(child, SANITIZED_DB);
              }
              await SANITIZED_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
            } else {
              // @TODO Ensure design docs are in the database.
              await saveFormInfo(processedResult, REPORTING_DB);
              await saveFlatFormResponse(processedResult, REPORTING_DB);
              // Index the view now.
              await REPORTING_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})

              // Sanitizing the data:
              // Repeat the flattening in order to deliver sanitized (non-PII) output
              flatResponse = await generateFlatResponse(doc, true, groupId);
              // Process the flatResponse
              processedResult = flatResponse
              // The collector's profile is joined here too, so a sanitized row still says who
              // collected it; attachUserProfile drops the profile's PII columns in this pass.
              if (processedResult.formId !== 'user-profile') {
                processedResult = await attachUserProfile(processedResult, SANITIZED_DB, sourceDb, true)
              }
              // @TODO Ensure design docs are in the database.
              await saveFormInfo(processedResult, SANITIZED_DB);
              await saveFlatFormResponse(processedResult, SANITIZED_DB);
              // Index the view now.
              await SANITIZED_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
            }
          }
          if (doc.type === 'case') {
            let numInf = getItemValue(doc, 'numinf')
            let participant_id = getItemValue(doc, 'participant_id')

            const startUnixtime = doc.startUnixtime
            const lastSaveUnixtime = doc.lastSaveUnixtime

            // output participants
            for (const participant of doc.participants) {
              const flattenedParticipant = {
                ...participant,
                ...(participant.data ? Object.keys(participant.data).reduce((safeData, key)=>{return {...safeData, [`data_${key}`]:participant.data[key]}},{}):{}),
                _id: participant.id,
                caseId: doc._id,
                numInf: participant.participant_id === participant_id ? numInf : '',
                formId: "participant",
                startUnixtime,
                lastSaveUnixtime,
                groupId
              }
              await saveFormInfo(flattenedParticipant, REPORTING_DB);
              await saveFlatFormResponse(flattenedParticipant, REPORTING_DB);
              // Index the view now.
              await REPORTING_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
              // @TODO Ensure design docs are in the database.
              await saveFormInfo(flattenedParticipant, SANITIZED_DB);
              await saveFlatFormResponse(flattenedParticipant, SANITIZED_DB);
              // Index the view now.
              await SANITIZED_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
            }
            
          
            // output case-events
            for (const event of doc.events) {
              // output event-forms
              if (event['eventForms']) {
                for (const eventForm of event['eventForms']) {
                  // for (let index = 0; index < event['eventForms'].length; index++) {
                  // const eventForm = event['eventForms'][index]
                  try {
                    const flattenedEventForm = { 
                      ...eventForm,
                      formId: "event-form",
                      ...(eventForm.data ? Object.keys(eventForm.data).reduce((safeData, key)=>{return {...safeData, [`data_${key}`]:eventForm.data[key]}},{}):{}),
                      _id: eventForm.id,
                      startUnixtime,
                      lastSaveUnixtime,
                      groupId
                    };
                    await saveFormInfo(flattenedEventForm, REPORTING_DB);
                    await saveFlatFormResponse(flattenedEventForm, REPORTING_DB);
                    // Index the view now.
                    await REPORTING_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
                    // @TODO Ensure design docs are in the database.
                    await saveFormInfo(flattenedEventForm, SANITIZED_DB);
                    await saveFlatFormResponse(flattenedEventForm, SANITIZED_DB);
                    // Index the view now.
                    await SANITIZED_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
                  } catch (e) {
                    if (e.status !== 404) {
                      console.log("Error processing eventForm: " + JSON.stringify(e) + " e: " + e)
                    }
                  }
                }
              } else {
                console.log("CSV - NO eventForms! doc _id: " + doc._id + " in database " +  sourceDb.name + " event: " + JSON.stringify(event))
              }
              // Make a clone of the event so we can delete part of it but not lose it in other iterations of this code
              // Note that this clone is only a shallow copy; however, it is safe to delete top-level properties.
              const eventClone = Object.assign({}, event);
              // Delete the eventForms array from the case-event object - we don't want this duplicate structure 
              // since we are already serializing each event-form and have the parent caseEventId on each one.
              delete eventClone.eventForms
              const flattenedCaseEvent = 
                {
                  ...eventClone,
                  ...(eventClone.data ? Object.keys(eventClone.data).reduce((safeData, key)=>{return {...safeData, [`data_${key}`]:eventClone.data[key]}},{}):{}),
                  _id: eventClone.id,
                  formId: "case-event",
                  startUnixtime,
                  lastSaveUnixtime,
                  groupId
                };
                await saveFormInfo(flattenedCaseEvent, REPORTING_DB);
                await saveFlatFormResponse(flattenedCaseEvent, REPORTING_DB);
                // Index the view now.
                await REPORTING_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
                // @TODO Ensure design docs are in the database.
                await saveFormInfo(flattenedCaseEvent, SANITIZED_DB);
                await saveFlatFormResponse(flattenedCaseEvent, SANITIZED_DB);
                // Index the view now.
                await SANITIZED_DB.query('tangy-reporting/resultsByGroupFormId', {limit: 0})
            }
          }
          resolve(data)
        } catch(e) {
          reject(e)
        }
      })
    },
    groupNew: function(data) {
      return new Promise(async (resolve, reject) => {
        const {groupName, appConfig} = data
        await createGroupDatabase(groupName, '-reporting')
        await createGroupDatabase(groupName, '-reporting-sanitized')
        await insertGroupReportingViews(groupName)
        resolve(data)
      })
    }
  }
}

const getItemValue = (doc, variableName) => {
  const variablesByName = doc.items.reduce((variablesByName, item) => {
    for (const input of item.inputs) {
      variablesByName[input.name] = input.value;
    }
    return variablesByName;
  }, {});
  return variablesByName[variableName];
};


/** This function processes form response for csv.
 *
 * @param formResponse
 * @param {boolean} sanitized - flag if data must filter data based on the identifier flag.
 *
 * @param groupId
 * @returns {object} processed results for csv
 */

const  generateFlatResponse = async function (formResponse, sanitized, groupId) {
  let flatFormResponse
  if (formResponse.form.id === '') {
    formResponse.form.id = 'blank'
  }
  // Legacy teach registers have only `timestamp`; fall back to it for start/end so the datetimes derive correctly.
  if (formResponse.type === 'attendance' || formResponse.type === 'behavior' || formResponse.type === 'scores') {
    if (!formResponse.startUnixtime && formResponse.timestamp) { formResponse.startUnixtime = formResponse.timestamp }
    if (!formResponse.endUnixtime && formResponse.timestamp) { formResponse.endUnixtime = formResponse.timestamp }
  }
  const cycleSequencesReplacer = new RegExp('\n', 'g')
  const startDatetime = exportDatetime(formResponse.startUnixtime)
  const endDatetime = exportDatetime(formResponse.endUnixtime)
  flatFormResponse = {
    _id: formResponse._id,
    formId: formResponse.form.id,
    cycleSequences: formResponse.form.cycleSequences ? formResponse.form.cycleSequences.replace(cycleSequencesReplacer, '  ') : '',
    sequenceOrderMap: formResponse.form.sequenceOrderMap ? formResponse.form.sequenceOrderMap : '',
    startUnixtime: formResponse.startUnixtime || '',
    startDatetime: startDatetime,
    endUnixtime: formResponse.endUnixtime || '',
    endDatetime: endDatetime,
    lastSaveUnixtime: formResponse.lastSaveUnixtime || '',
    buildId: formResponse.buildId || '',
    buildChannel: formResponse.buildChannel || '',
    deviceId: formResponse.deviceId || '',
    groupId: formResponse.groupId || '',
    complete: formResponse.complete,
    verified: formResponse?.verified||'',
    tangerineModifiedOn: formResponse?.tangerineModifiedOn||'',
    // NOTE: Doubtful that anything with an archived flag would show up here because it would have been deleted already in 'Delete from the -reporting db.'
    archived: formResponse?.archived||'',
    tangerineModifiedByUserId: formResponse?.tangerineModifiedByUserId||'',
    ...formResponse.caseId ? {
      caseId: formResponse.caseId,
      eventId: formResponse.eventId,
      eventFormId: formResponse.eventFormId,
      participantId: formResponse.participantId || ''
    } : {},
    // A Teach re-sit of one section: the child's main record it re-sits, and which section.
    ...formResponse.repeatOf ? {
      repeatOf: formResponse.repeatOf,
      repeatSection: formResponse.repeatSection || ''
    } : {}
  };
  if (formResponse.type === 'attendance' || formResponse.type === 'behavior' || formResponse.type === 'scores') {
    // log.info(`Saving flatFormResponse for type ${formResponse.type} `)
    // `timestamp` intentionally NOT emitted — superseded by startUnixtime/endUnixtime (+ their
    // startDatetime/endDatetime, already set for all docs above). reportDate stays the day key.
    flatFormResponse['classId'] = formResponse.classId
    flatFormResponse['grade'] = formResponse.grade
    flatFormResponse['period'] = formResponse.period
    flatFormResponse['schoolName'] = formResponse.schoolName
    flatFormResponse['schoolYear'] = formResponse.schoolYear
    flatFormResponse['reportDate'] = formResponse.reportDate
    flatFormResponse['curriculumId'] = formResponse.curriculumId
    flatFormResponse['type'] = formResponse.type
    if (formResponse.type === 'attendance') {
      flatFormResponse['attendanceList'] = formResponse.attendanceList
    } else if (formResponse.type === 'behavior') {
      // flatFormResponse['studentBehaviorList'] = formResponse.studentBehaviorList
      const studentBehaviorList = formResponse.studentBehaviorList.map(record => {
        const student = {}
        Object.keys(record).forEach(key => {
          if (key === 'behavior') {
            student[key + '.formResponseId'] = record[key]['formResponseId']
            student[key + '.internal'] = record[key]['internal']
            student[key + '.internalPercentage'] = record[key]['internalPercentage']
            // console.log("special processing for behavior: " + JSON.stringify(student) )
          } else {
            // console.log("key: " + key + " record[key]: " + record[key])
            student[key] = record[key]
          }
        })
        return student
      })
      flatFormResponse['studentBehaviorList'] = studentBehaviorList
    } else if (formResponse.type === 'scores') {
      flatFormResponse['scoreList'] = formResponse.scoreList
    }
    Object.entries(teachFlatten.registerFields(formResponse)).forEach(([k, v]) => {
      if (!(k in flatFormResponse)) { flatFormResponse[k] = v }
    })
  }
  
  // The form DEFINITIONS say which inputs are PII; the stored flag alone misses records saved
  // before an input was marked. See reporting-identifiers.js.
  const identifierNames = sanitized ? await identifiers.identifierNamesOrNull(groupId, log) : []
  let formID = formResponse.form.id;
  for (let item of formResponse.items) {
    flatFormResponse[`${item.id}_firstOpenTime`]= item.firstOpenTime? item.firstOpenTime:''
    flatFormResponse[`${item.id}_disabled`] = item.disabled ? 'true' : 'false'
    for (let input of item.inputs) {
      let sanitize = false;
      if (sanitized) {
        if (identifiers.isIdentifierInput(input, identifierNames)) {
          sanitize = true
        }
      }
      if (!sanitize) {
        if (input.tagName === 'TANGY-LOCATION') {
          // Populate the id, label and metadata columns for TANGY-LOCATION levels in the current location list.
          // The location list may be change over time. When values are changed, we attempt to adjust 
          // so the current values appear in the outputs.

          // This input has an attribute 'locationSrc' with a path to the location list that starts with './assets/'
          // We need to compare file names instead of paths since it is different on the server
          const locationSrc = input.locationSrc ? path.parse(input.locationSrc).base : `location-list.json`
          const locationList = await tangyModules.getLocationListsByLocationSrc(groupId, locationSrc)
          locationKeys = []
          for (let group of input.value) {
            tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.${group.level}`, group.value)
            locationKeys.push(group.value)

            if (!locationList) {
              // Since tangy-form v4.42.0, tangy-location widget saves the label in the value
              // use the label value saved in the form response if it is not found in the current location list.
              // If no label appears in the form response, then we put 'orphanced' for the label. 
              const valueLabel = group.label ? group.label : 'orphaned'
              tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.${group.level}_label`, valueLabel)
            } else {
              try {
                const location = getLocationByKeys(locationKeys, locationList)
                for (let keyName in location) {
                  if (['descendantsCount', 'children', 'parent', 'id'].includes(keyName)) {
                    continue
                  }
                  tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.${group.level}_${keyName}`, location[keyName])                
                }
              } catch (e) {
                const valueLabel = group.label ? group.label : 'orphaned'
                tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.${group.level}_label`, valueLabel)
              }
            }
          }
        } else if (input.tagName === 'TANGY-RADIO-BUTTONS' || input.tagName === 'TANGY-RADIO-BLOCKS') {
          // Expected value type of input.value is Array, but custom logic may accidentally assign a different data type.
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, Array.isArray(input.value) 
            ? input.value.find(input => input.value == 'on')
              ? input.value.find(input => input.value == 'on').name
              : ''
            : `${input.value}`
          )
        } else if (input.tagName === 'TANGY-RADIO-BUTTON') {
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value
              ? '1'
              : '0'
          )
        } else if (input.tagName === 'TANGY-CHECKBOXES') {
          // Expected value type of input.value is Array, but custom logic may accidentally assign a different data type.
          if (Array.isArray(input.value)) {
            for (let checkboxInput of input.value) {
              tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}_${checkboxInput.name}`, checkboxInput.value
                  ? "1"
                  : "0"
              )
            }
          } else {
            tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, `${input.value}`) 
          }
        } else if (input.tagName === 'TANGY-CHECKBOX') {
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value
              ? "1"
              : "0"
          )
        } else if (input.tagName === 'TANGY-SIGNATURE') {
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value
              ? `${process.env.T_PROTOCOL}://${process.env.T_HOST_NAME}/group-responses/variable/${groupId}/${formResponse._id}/${input.name}`
              : ""
          )         
        } else if (input.tagName === 'TANGY-PHOTO-CAPTURE') {
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value
              ? `${process.env.T_PROTOCOL}://${process.env.T_HOST_NAME}/group-responses/variable/${groupId}/${formResponse._id}/${input.name}`
              : ""
          )         
        } else if (input.tagName === 'TANGY-VIDEO-CAPTURE') {
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value
              ? `${process.env.T_PROTOCOL}://${process.env.T_HOST_NAME}/group-responses/variable/${groupId}/${formResponse._id}/${input.name}`
              : ""
          )
        } else if (input.tagName === 'TANGY-AUDIO-RECORDING') {
          // A background recording resumed N times is N files: this column is part 1, <name>_p2 ... the rest.
          // recordingPart counts as answered: responses saved before the answer was set have parts but no value.
          const url = `${process.env.T_PROTOCOL}://${process.env.T_HOST_NAME}/group-responses/variable/${groupId}/${formResponse._id}/${input.name}`
          // Capped: the count comes from a device, and one record must not stall the export.
          const parts = Math.min(Math.floor(Number(input.recordingPart)) || 0, MAX_RECORDING_PARTS)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value || parts > 0 ? url : "")
          for (let part = 2; part <= parts; part++) {
            tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}_p${part}`, `${url}?part=${part}`)
          }
        } else if (input.tagName === 'TANGY-EFTOUCH') {
          let elementKeys = Object.keys(input.value);
          for (let key of elementKeys) {
            tangyModules.setVariable(flatFormResponse, 
              input, 
              `${formID}.${item.id}.${input.name}.${key}`, 
              Array.isArray(input.value[key])
                ? input.value[key].join('|')
                : input.value[key]
            )
          }
        } else if (input.tagName === 'TANGY-TIMED') {
          let hitLastAttempted = false
          let numberOfItemsCorrect = 0
          for (let toggleInput of input.value) {
            let derivedValue = ''
            if (hitLastAttempted === true) {
              // Not attempted.
              derivedValue = '.'
            } else if (toggleInput.value === 'on' || toggleInput.pressed === true) {
              // If toggle is 'on' (manually pressed) or pressed is true (row marked), the item is incorrect.
              derivedValue = '0'
            } else {
              // Correct.
              derivedValue = '1'
            }
            tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}_${toggleInput.name}`, derivedValue)
            if (derivedValue === '1') numberOfItemsCorrect++
            if (toggleInput.highlighted === true) {
              hitLastAttempted = true
            }
          }
          ;
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.duration`, input.duration)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.time_remaining`, input.timeRemaining)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.gridAutoStopped`, input.gridAutoStopped)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.autoStop`, input.autoStop)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.item_at_time`, input.gridVarItemAtTime ? input.gridVarItemAtTime : '')
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.time_intermediate_captured`, input.gridVarTimeIntermediateCaptured ? input.gridVarTimeIntermediateCaptured : '')
          // Calculate Items Per Minute.
          let numberOfItemsAttempted = input.value.findIndex(el => el.highlighted ? true : false) + 1
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.number_of_items_correct`, numberOfItemsCorrect)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.number_of_items_attempted`, numberOfItemsAttempted)
          let timeSpent = input.duration - input.timeRemaining
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.items_per_minute`, Math.round(numberOfItemsCorrect / (timeSpent / 60)))
        } else if (input.tagName === 'TANGY-UNTIMED-GRID') {
          let hitLastAttempted = false
          let numberOfItemsCorrect = 0
          for (let toggleInput of input.value) {
            let derivedValue = ''
            if (hitLastAttempted === true) {
              // Not attempted.
              derivedValue = '.'
            } else if (toggleInput.value === 'on' || toggleInput.pressed === true) {
              // Incorrect.
              derivedValue = '0'
            } else {
              // Correct.
              derivedValue = '1'
            }
            tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}_${toggleInput.name}`, derivedValue)
            if (derivedValue === '1') numberOfItemsCorrect++
            if (toggleInput.highlighted === true) {
              hitLastAttempted = true
            }
          }
          ;
          let numberOfItemsAttempted = input.value.findIndex(el => el.highlighted ? true : false) + 1
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.number_of_items_correct`, numberOfItemsCorrect)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.number_of_items_attempted`, numberOfItemsAttempted)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.gridAutoStopped`, input.gridAutoStopped)
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.autoStop`, input.autoStop)
        } else if (input.tagName === 'TANGY-BOX' || (input.tagName === 'TANGY-TEMPLATE' && input.value === undefined) || input.name === '') {
          // Do nothing :).
        } else if (input && typeof input.value === 'string') {
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value)
        } else if (input && typeof input.value === 'number') {
          tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}`, input.value)
        } else if (input && Array.isArray(input.value)) {
          for (let group of input.value) {
            tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.${group.name}`, group.value)
          }
        } else if ((input && typeof input.value === 'object') && (input && !Array.isArray(input.value)) && (input && input.value !== null)) {
          let elementKeys = Object.keys(input.value);
          for (let key of elementKeys) {
            tangyModules.setVariable(flatFormResponse, input, `${formID}.${item.id}.${input.name}.${key}`, input.value[key])
          }
          ;
        }
        tangyModules.setResponseTimes(flatFormResponse, input, `${formID}.${item.id}.${input.name}.`)
        tangyModules.setDigestColumns(flatFormResponse, input, `${formID}.${item.id}.${input.name}.`)
      } // sanitize
    }
  }

  if (sanitized) { identifiers.dropIdentifierColumns(flatFormResponse, identifierNames) }
  const ownColumns = new Set(Object.keys(flatFormResponse))
  let data = await tangyModules.hook("csv_flatFormReponse", {groupId, flatFormResponse, formResponse});
  if (sanitized) {
    // A hook runs after the loop above and can copy an identifier back in under another key (the
    // class module's `sr_<field>`), so the rule is re-applied to whatever the hooks added.
    identifiers.dropIdentifierColumnsAddedByHooks(data.flatFormResponse, ownColumns, identifierNames)
  }
  return data.flatFormResponse;
};

function getLocationByKeys(keys, locationList) {
  let locationKeys = [...keys]
  let currentLevel = locationList.locations[locationKeys.shift()]
  for (let key of locationKeys ) {
    currentLevel = currentLevel.children[key]
  }
  return currentLevel
}

function saveFormInfo(flatResponse, db) {
  return new Promise(async (resolve, reject) => {
    // Find any new headers and insert them into the headers doc.
    let foundNewHeaders = false
    let formDoc = {
      _id: flatResponse.formId,
      columnHeaders: []
    }
    // Get the doc if it already exists.
    try {
      let doc = await db.get(formDoc._id)
      formDoc = doc
    } catch(e) {
      // It's a new doc, no worries.
    }
    Object.keys(flatResponse).forEach(key => {
      if (formDoc.columnHeaders.find(header => header.key === key) === undefined) {
        // Carve out the string that editor puts in IDs in order to make periods more reliable for determining data according to period delimited convention.
        let safeKey = key.replace('form-0.', '')

        // Make the header property (AKA label) just the variable name.
        const firstOccurenceIndex = safeKey.indexOf('.')
        const secondOccurenceIndex = safeKey.indexOf('.', firstOccurenceIndex+1)
        let keyArray = key.split('.')
        // console.log("key: " + key + " keyArray: " + JSON.stringify(keyArray))
        // Preserve the namespacing of user-profile
        if (keyArray[0] === 'user-profile') {
          formDoc.columnHeaders.push({ key, header: safeKey })
        } else {
          formDoc.columnHeaders.push({ key, header: safeKey.substr(secondOccurenceIndex+1, safeKey.length) })
        }
        foundNewHeaders = true
      }
    })
    const teachListNameForHeaders = teachFlatten.getTeachListName(flatResponse.type)
    // Legacy nested-list teach docs only: per-student docs (Option 2) carry no list — their sr_
    // columns are already registered by the general Object.keys(flatResponse) loop above. Guard so
    // an exploded child doc (type attendance/behavior/scores, no list) doesn't crash here.
    if (teachListNameForHeaders && Array.isArray(flatResponse[teachListNameForHeaders])) {
      const listName = teachListNameForHeaders
      flatResponse[listName].forEach(record => {
        Object.keys(record).forEach(key => {
          // console.log("key: " + key + " record[key]: " + record[key])
          if (formDoc.columnHeaders.find(header => header.key === key) === undefined) {
            // Carve out the string that editor puts in IDs in order to make periods more reliable for determining data according to period delimited convention.
            let safeKey = key.replace('form-0.', '')
            // Make the header property (AKA label) just the variable name.
            const firstOccurenceIndex = safeKey.indexOf('.')
            const secondOccurenceIndex = safeKey.indexOf('.', firstOccurenceIndex + 1)
            let keyArray = key.split('.')
            // console.log("key: " + key + " keyArray: " + JSON.stringify(keyArray))
            // Preserve the namespacing of user-profile
            if (keyArray[0] === 'user-profile') {
              formDoc.columnHeaders.push({key, header: safeKey})
            } else {
              formDoc.columnHeaders.push({key, header: safeKey.substr(secondOccurenceIndex + 1, safeKey.length)})
            }
            foundNewHeaders = true
          }
        })
      })
    }
    if (foundNewHeaders) {
      try {
        await db.put(formDoc)
      } catch(err) {
        log.error("Error processing columnHeaders in " + db.name + " flatResponse: " + JSON.stringify(flatResponse) + " formDoc: " + JSON.stringify(formDoc) + " Error: " + err)
        reject(err)
      }
    }
    resolve(true)
  })
}

function saveFlatFormResponse(doc, db) {
  return new Promise((resolve, reject) => {
    db.get(doc._id)
        .then(oldDoc => {
          // Overrite the _rev property with the _rev in the db and save again.
          const updatedDoc = Object.assign({}, doc, { _rev: oldDoc._rev });
          db.put(updatedDoc)
              .then(_ => resolve(true))
              .catch(error => reject(`Could not save Flattened Form Response ${JSON.stringify(updatedDoc._id)} because Error of ${JSON.stringify(error)}`))
        })
        .catch(error => {
          db.put(doc)
              .then(_ => resolve(true))
              .catch(error => reject(`Could not save Flattened Form Response ${JSON.stringify(doc)._id} because Error of ${JSON.stringify(error)}`))
        });
  })
}



async function attachUserProfile(doc, reportingDb, sourceDb, sanitized = false) {
    try {
      let userProfileId = doc.tangerineModifiedByUserId
      if (!userProfileId) {
        // try an older profileId
        console.log("CSV generation - using older userProfileId as key instead of tangerineModifiedByUserId: " + userProfileId)
        // Find the key that points to user profile ID.
        const userProfileIdKey = Object.keys(doc).find(key => key.includes('userProfileId'))
        userProfileId = doc[userProfileIdKey]
      }
      // console.log("CSV generation for doc _id: " + doc._id + "; adding userProfile to doc with userProfileId: " + userProfileId + " ")
      let  userProfileDoc;
      if (userProfileId !== 'Editor') {
        // Get the user profile.
        try {
          userProfileDoc = await reportingDb.get(userProfileId)
        } catch (e) {
          // log.debug("Info: CSV reportingDb " + reportingDb.name + " does not yet have userProfileId: " + userProfileId + " doc id: " + doc._id + " Error: " + JSON.stringify(e))
          // If it is not (yet) in the reporting db, then try to get it from the sourceDb.
          try {
            let userProfileDocOriginal = await sourceDb.get(userProfileId)
            userProfileDoc = await generateFlatResponse(userProfileDocOriginal, sanitized, sourceDb.name);
          } catch (e) {
            // console.log("Error: sourceDb:  " + sourceDb.name + " unable to fetch userProfileId: " + userProfileId + " Error: " + JSON.stringify(e) + " e: " + e.message)
          }
        }

        // Return with merged profile into doc but keep keys namespaced by `user-profile.`. 
        let docWithProfile =  Object.assign({}, doc, Object.keys(userProfileDoc).reduce((acc, key) => {
          let docNamespaced;
          let keyArray = key.split('.')
          // console.log("key: " + key + " keyArray: " + JSON.stringify(keyArray))
          if (keyArray[0] === 'user-profile') {
            docNamespaced = Object.assign({}, acc, { [`${key}`]: userProfileDoc[key] })
          } else {
            docNamespaced = Object.assign({}, acc, { [`user-profile.${key}`]: userProfileDoc[key] })
          }
          return docNamespaced
        }, {}))
        // Remove some unnecessary properties
        delete docWithProfile['user-profile._rev']
        delete docWithProfile['user-profile.formId']
        delete docWithProfile['user-profile.startUnixtime']
        delete docWithProfile['user-profile.endUnixtime']
        delete docWithProfile['user-profile.lastSaveUnixtime']
        delete docWithProfile['user-profile.buildId']
        delete docWithProfile['user-profile.buildChannel']
        delete docWithProfile['user-profile.deviceId']
        delete docWithProfile['user-profile.groupId']
        delete docWithProfile['user-profile.complete']
        delete docWithProfile['user-profile.item1_firstOpenTime']
        delete docWithProfile['user-profile.item1.location']

        if (sanitized) {
          // A sanitized profile row can predate a name joining the pii list, so the rule is applied
          // again to every joined column; with unreadable definitions none of them is kept.
          const names = await identifiers.identifierNamesOrNull(sourceDb.name, log)
          identifiers.dropIdentifierColumnsAddedByHooks(docWithProfile, new Set(Object.keys(doc)), names)
        }

        return docWithProfile
      } else {
        // No user profile for editor
        console.log("Returning doc instead of docWithProfile since this is Editor.")
        return doc
      }
      
    } catch (error) {
      // console.log("Returning doc instead of docWithProfile because user profile not uploaded yet.")
      return doc
    }
}

/**
 * Explode a flattened teach register into per-student export rows (see reporting-teach-flatten.js).
 * Descriptive fields come from the current student-registration doc, skipped when `sanitized`.
 * Child `_id` is `${registerId}-${studentId}`, so re-runs are idempotent.
 */
async function explodeTeachRegister(flatDoc, listName, sourceDb, groupId, sanitized) {
  const list = Array.isArray(flatDoc[listName]) ? flatDoc[listName] : [];
  let descriptiveFields = [];
  if (!sanitized) {
    try {
      const appConfig = JSON.parse(await fs.readFile(`/tangerine/client/content/groups/${groupId}/app-config.json`, "utf8"));
      const allow = (appConfig.teachProperties && appConfig.teachProperties.studentRegistrationFields) || [];
      descriptiveFields = Array.isArray(allow) ? allow.filter(f => f && f !== 'id' && f !== 'classId') : [];
    } catch (e) { /* no app-config / no allowlist -> no descriptive fields */ }
  }
  // Register-level context copied onto every child row (minus the list itself and couch internals).
  const registerContext = {};
  Object.keys(flatDoc).forEach(k => {
    if (k === listName || k === '_id' || k === '_rev') { return; }
    registerContext[k] = flatDoc[k];
  });
  // Resolve (and cache) the CURRENT student-registration doc's input values by student id.
  const studentCache = {};
  const resolveStudent = async (studentId) => {
    if (sanitized || !studentId) { return null; }
    if (Object.prototype.hasOwnProperty.call(studentCache, studentId)) { return studentCache[studentId]; }
    let values = null;
    try { values = teachFlatten.extractStudentValues(await sourceDb.get(studentId)); }
    catch (e) { values = null; /* student doc not present -> snapshot fallback */ }
    studentCache[studentId] = values;
    return values;
  };

  // A sanitized row must not carry the name the register item holds (buildStudentRow copies every
  // item field). Unreadable definitions keep only the register context and the two keys.
  const identifierNames = sanitized ? await identifiers.identifierNamesOrNull(groupId, log) : [];
  const keepWhenUnknown = new Set([...Object.keys(registerContext), 'sr_student_id', 'sr_classId']);
  const children = [];
  for (const item of teachFlatten.rowItems(list)) {
    const studentId = item && item.id;
    const studentValues = await resolveStudent(studentId);
    const row = teachFlatten.buildStudentRow(item, studentValues, registerContext, descriptiveFields);
    if (sanitized) { identifiers.dropIdentifierColumnsFromRow(row, identifierNames, keepWhenUnknown); }
    row._id = teachFlatten.rowId(flatDoc._id, studentId);
    children.push(row);
  }
  return children;
}

/**
 * Delete a teach register's existing reporting children (and any legacy register-level doc) before
 * re-inserting the current set, so a student removed from the register doesn't leave an orphan row.
 * Range [registerId, registerId￿] covers `registerId` itself and every `registerId-<studentId>`.
 */
async function deleteReportingChildren(db, registerId) {
  let res;
  try {
    res = await db.allDocs({ startkey: `${registerId}`, endkey: `${registerId}￿` });
  } catch (e) {
    // Only a missing reporting database is "nothing to clean up". Anything else would leave a removed
    // student's row in the export with no trace, so it is thrown to the hook's caller.
    if (isNotFound(e)) { return; }
    throw e;
  }
  const toDelete = (res.rows || []).map(r => ({ _id: r.id, _rev: r.value.rev, _deleted: true }));
  if (!toDelete.length) { return; }
  // bulkDocs reports a row it could not delete as `{ error }` in its answer, not as a throw.
  const failed = (await db.bulkDocs(toDelete) || []).filter(r => r && r.error);
  if (failed.length) {
    throw new Error(`deleteReportingChildren(${registerId}): ${failed.length} row(s) not deleted: ${failed.map(r => `${r.id} (${r.error})`).join(', ')}`);
  }
}

// Exported for the spec; the module loader reads only `name` and `hooks`.
module.exports.generateFlatResponse = generateFlatResponse
module.exports.explodeTeachRegister = explodeTeachRegister
module.exports.deleteReportingChildren = deleteReportingChildren
