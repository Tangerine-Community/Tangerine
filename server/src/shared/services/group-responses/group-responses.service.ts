import { DbService } from './../db/db.service';
import { Injectable, ForbiddenException, ConflictException } from '@nestjs/common';
import { TangerineConfigService } from '../tangerine-config/tangerine-config.service';
import { Group } from '../../classes/group';
import PouchDB from 'pouchdb'
import { v4 as UUID } from 'uuid'
import { BehaviorSubject, Observable, Subject } from 'rxjs';
const { updateGroupSearchIndex } = require('../../../scripts/update-group-search-index.js')
const { updateGroupArchivedIndex } = require('../../../scripts/update-group-archived-index.js')
const DB = require('../../../db')
const log = require('tangy-log').log
const fs = require('fs-extra')
const tangyModules = require('../../../modules/index.js')()
const uuid = require('uuid')
const { getOrNull } = require('../../../util/couch-docs.js')
const { writeRefusal } = require('../../../security/write-scope.js')

interface PouchDbFindOptions {
  selector:any,
  fields:Array<string>
  sort:Array<any>
  limit:number
  skip:number
  user_index:string
}

@Injectable()
export class GroupResponsesService {

  constructor(
    private readonly dbService:DbService
  ) {}

  async list(groupId, start:number, limit:number) {
    const groupDb = this.getGroupsDb(groupId)
    const options = <any>{ include_docs:true }
    if (start) options.start = start
    if (limit) options.limit = limit
    const response  = await groupDb.allDocs(options)
    return response
      .rows
      .map(row => row.doc)
  }

  /**
   * Run-5 #6: the editor's Responses list (newest first) or, with `id`, the id-prefix search.
   * TangyFormResponse documents only.
   */
  async responses(groupId, { limit, skip, id }: { limit?, skip?, id? }) {
    const groupDb = this.getGroupsDb(groupId)
    const options = <any>{ include_docs: true }
    if (limit) options.limit = Number(limit)
    if (skip) options.skip = Number(skip)
    let result
    if (id) {
      options.startkey = `${id}`
      options.endkey = `${id}￰`
      result = await groupDb.allDocs(options)
    } else {
      options.descending = true
      result = await groupDb.query('responsesByStartUnixTime', options)
    }
    return result.rows.map(row => row.doc).filter(doc => doc && doc.collection === 'TangyFormResponse')
  }

  async byFormId(groupId, formId, limit?, skip?) {
    const groupDb = this.getGroupsDb(groupId)
    const options = <any>{ key: formId, include_docs: true }
    if (limit) options.limit = Number(limit)
    if (skip) options.skip = Number(skip)
    const result = await groupDb.query('responsesByFormId', options)
    return result.rows.map(row => row.doc)
  }

  /** Raw view rows: the dashboard reads `rows` itself. */
  async byMonthAndFormId(groupId, keys, limit?, skip?) {
    const groupDb = this.getGroupsDb(groupId)
    const options = <any>{ key: keys, include_docs: true }
    if (limit) options.limit = Number(limit)
    if (skip) options.skip = Number(skip)
    return await groupDb.query('responsesByMonthAndFormId', options)
  }

  /**
   * One input's value: a stored jpeg/png as an image, a recorded file from the group's uploads folder,
   * else the typed text as text/plain (never text/html on the editor origin: CSV exports link here).
   */
  async variableValue(groupId, responseId, variableName, partParam?):Promise<{ type?:string, body?:any, filePath?:string, notFound?:boolean }> {
    const doc = <any>await this.getGroupsDb(groupId).get(responseId)
    const inputs = (doc.items || []).reduce((all, item) => Array.isArray(item.inputs) ? [...all, ...item.inputs] : all, [])
    const input = inputs.find(i => i.name === variableName)
    const value = input ? String(input.value) : 'undefined'
    const dataType = input ? input.dataType : 'undefined'
    // A resumed background recording: ?part=2 ... is <name>_<id>_p2 ... Anything else is part 1.
    const part = /^[0-9]+$/.test(String(partParam || '')) ? Number(partParam) : 1
    const partSuffix = part > 1 ? `_p${part}` : ''
    if (value.includes('data:image/jpeg')) {
      return { type: 'jpeg', body: Buffer.from(value.replace('data:image/jpeg;base64,', ''), 'base64') }
    }
    if (value.includes('data:image/png')) {
      return { type: 'png', body: Buffer.from(value.replace('data:image/png;base64,', ''), 'base64') }
    }
    if (value.includes('blob:file') || value.includes('blob:http') || value.includes('blob:https') || (dataType === 'audio/webm' && input && input.recordingPart > 0)) {
      let extension = 'jpg'
      if (dataType === 'video') extension = 'webm'
      else if (dataType === 'audio/wav') extension = 'wav'
      else if (dataType === 'audio/webm') extension = 'weba'
      // The input name comes from a device: the file must stay inside the group's uploads folder.
      const fileName = `${variableName}_${responseId}${partSuffix}.${extension}`
      const insideUploads = !/[\/\\]/.test(fileName) && !fileName.includes('..')
      const dir = `/tangerine/client/content/groups/${groupId}/client-uploads/`
      // An online-survey recording made in Safari is MP4 (routes/online-survey-media.js): .mp4 for
      // video, .m4a for audio, looked for only when the WebM file is not there.
      const fallback = { webm: ['mp4', 'video/mp4'], weba: ['m4a', 'audio/mp4'] }[extension]
      const fallbackPath = fallback && `${dir}${variableName}_${responseId}${partSuffix}.${fallback[0]}`
      if (insideUploads && fs.existsSync(dir + fileName)) return { type: extension, filePath: dir + fileName }
      if (insideUploads && fallback && fs.existsSync(fallbackPath)) return { type: fallback[1], filePath: fallbackPath }
      return { notFound: true }
    }
    return { type: 'text/plain', body: value }
  }

  async find(groupId, query:PouchDbFindOptions) {
    const groupDb = this.getGroupsDb(groupId)
    const response  = await groupDb.find(query)
    return response.docs
  }

  /**
   * Specify which index to use - either 'search' or 'archived'
   * @param groupId
   * @param phrase
   * @param index - either 'search' or 'archived'
   * @param limit
   * @param skip
   */
  async search(groupId, phrase:string, index:string, limit = 50, skip = 0) {
    if (typeof index === 'undefined') {
      index = 'search'
    }
    if (index ==='archived') {
      await updateGroupArchivedIndex(groupId)
    } else {
      await updateGroupSearchIndex(groupId)
    }
    const groupDb = this.getGroupsDb(groupId)
    const result  = await groupDb.query(
      index,
      phrase
        ? { 
          startkey: `${phrase}`.toLocaleLowerCase(),
          endkey: `${phrase}\uffff`.toLocaleLowerCase(),
          include_docs: true,
          limit,
          skip
        }
        : {
          include_docs: true,
          limit,
          skip
        } 
    )
    const searchResults = result.rows.map(row => {
      const variables = row.doc.items.reduce((variables, item) => {
        return {
          ...variables,
          ...item.inputs.reduce((variables, input) => {
            return {
              ...variables,
              [input.name] : input.value
            }
          }, {})
        }
      }, {})
      return {
        _id: row.doc._id,
        matchesOn: row.value,
        formId: row.doc.form.id,
        formType: row.doc.type,
        lastModified: row.doc.lastModified,
        doc: row.doc,
        variables
      }
    })
    // Deduplicate the search results since the same case may match on multiple variables.
    return searchResults.reduce((uniqueResults, result) => {
      return uniqueResults.find(x => x._id === result._id)
        ? uniqueResults
        : [ ...uniqueResults, result ]
    }, [])
  }
  
  async create(groupId, responseData:any):Promise<Group> {
    const groupDb = this.getGroupsDb(groupId)
    await this.refuseWrite(groupDb, groupId, responseData)
    const response = await groupDb.put(responseData)
    return <Group>await groupDb.get(response.id)
  }

  async read(groupId, responseId) {
    const groupDb = this.getGroupsDb(groupId)
    let response
    try {
      response = <Group>await groupDb.get(responseId)
    } catch (e) {
      // Eat the error if it is a 404 - this is probably happening while viewing a form.
      if (e.status !== 404) {
        log.error(e)
      }
    }
    return response
  }

  async readRev(groupId, responseId, rev) {
    const groupDb = this.getGroupsDb(groupId)
    const response = <Group>await groupDb.get(responseId, {rev: rev})
    return response
  }

  async update(groupId, response) {
    const tangerineModifiedOn = Date.now()
    const groupDb = this.getGroupsDb(groupId)
    // Write against the revision that was checked: a change made after the check is a 409, never an
    // overwrite of a version nobody checked. A missing document is created; it never takes a
    // caller-supplied _rev.
    const stored = await this.refuseWrite(groupDb, groupId, response)
    const { _rev, ...body } = response
    try {
      await groupDb.put(stored ? { ...body, tangerineModifiedOn, _rev: stored._rev } : { ...body, tangerineModifiedOn })
    } catch (e) {
      // A failed save is never answered 200 with nothing saved.
      if (e && (e.status === 409 || e.name === 'conflict')) {
        throw new ConflictException({ error: 'conflict', reason: 'The record changed while it was being saved. Reload it and try again.' })
      }
      throw e
    }
    return <Group>await groupDb.get(response._id)
  }

  async delete(groupId, responseId) {
    const groupDb = this.getGroupsDb(groupId)
    const response = await groupDb.get(responseId)
    await groupDb.remove(response)
  }

  async index(groupId, index:any):Promise<void> {
    const groupDb = this.getGroupsDb(groupId)
    await groupDb.createIndex({ index })
  }

  /**
   * Admin-credential writes bypass the roster-guard, so run its rules here on the final vs stored document;
   * a refusal is a 403 with the reason. A read failure other than "missing" is thrown, never "new document".
   */
  private async refuseWrite(groupDb, groupId, doc) {
    const stored = doc && typeof doc._id === 'string' ? await getOrNull(groupDb, doc._id) : null
    const reason = writeRefusal(doc, stored, groupId)
    if (reason) {
      throw new ForbiddenException({ error: 'write_refused', reason })
    }
    return stored
  }

  private getGroupsDb(groupId) {
    return this.dbService.instantiate(groupId)
  }

}
