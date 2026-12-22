import { GroupResponsesService } from './../../shared/services/group-responses/group-responses.service';
import { Controller, Get, Post, Patch, Param, Body, Query, Req, Res, BadRequestException } from '@nestjs/common';
import { Request, Response } from 'express';
const log = require('tangy-log').log

// `_all_docs`, `_design/...`, `_changes`: CouchDB's own endpoints, not documents.
const refuseCouchEndpoint = (id) => {
  if (typeof id !== 'string' || id === '' || id.startsWith('_')) {
    throw new BadRequestException({ error: 'invalid_doc_id' })
  }
}

@Controller('group-responses')
export class GroupResponsesController {

  constructor(
    private readonly groupResponsesService: GroupResponsesService
  ) { }

  @Get('list/:groupId/:skip/:limit')
  async list(@Param('groupId') groupId, @Param('skip') skip, @Param('limit') limit) {
    return await this.groupResponsesService.list(groupId, skip, limit)
  }

  @Post('query/:groupId')
  async query(@Param('groupId') groupId, @Body('query') query) {
    return await this.groupResponsesService.find(groupId, query)
  }
  @Post('search/:groupId')
  async search(@Param('groupId') groupId, @Body('phrase') phrase, @Body('index') index) {
    return await this.groupResponsesService.search(groupId, phrase, index)
  }
  
  @Post('index/:groupId')
  async index(@Param('groupId') groupId, @Body('index') index) {
    await this.groupResponsesService.index(groupId, index)
    return {status: 'ok'}
  }

  @Post('create/:groupId')
  async create(@Param('groupId') groupId, @Body('response') response:any) {
    const freshDevice = await this.groupResponsesService.create(groupId, response)
    return freshDevice
  }

  @Get('read/:groupId/:responseId')
  async read(@Param('groupId') groupId, @Param('responseId') responseId) {
    refuseCouchEndpoint(responseId)
    return await this.groupResponsesService.read(groupId, responseId)
  }

  @Get('readRev/:groupId/:responseId/:rev')
  async readRev(@Param('groupId') groupId, @Param('responseId') responseId, @Param('rev') rev) {
    refuseCouchEndpoint(responseId)
    return await this.groupResponsesService.readRev(groupId, responseId, rev)
  }

  // Run-5 #6: the editor's Responses list and id search (was GET /api/:groupId/responses).
  @Get('responses/:groupId')
  async responses(@Param('groupId') groupId, @Query('limit') limit, @Query('skip') skip, @Query('id') id) {
    return await this.groupResponsesService.responses(groupId, { limit, skip, id })
  }

  // Run-5 #6: responses of one form (was GET /api/:groupId/responsesByFormId/:formId).
  @Get('byFormId/:groupId/:formId')
  async byFormId(@Param('groupId') groupId, @Param('formId') formId, @Query('limit') limit, @Query('skip') skip) {
    return await this.groupResponsesService.byFormId(groupId, formId, limit, skip)
  }

  // Run-5 #6: one input's value or media file; CSV exports link here (was /app/:groupId/response-variable-value).
  @Get('variable/:groupId/:responseId/:variableName')
  async variable(@Param('groupId') groupId, @Param('responseId') responseId, @Param('variableName') variableName,
    @Query('part') part, @Res() res: Response) {
    refuseCouchEndpoint(responseId)
    const out = await this.groupResponsesService.variableValue(groupId, responseId, variableName, part)
    if (out.notFound) return res.status(404).send({ statusCode: 404, data: 'Media file not found.' })
    res.type(out.type)
    return out.filePath ? res.sendFile(out.filePath) : res.send(out.body)
  }

  // - The caller is already resolved by `isAuthenticated` (header or cookie) on `req.user.name`; never decode the header again.
  @Post('update/:groupId')
  async update(@Param('groupId') groupId, @Body('response') response:any, @Req() request:Request) {
    const tangerineModifiedByUserId = request['user'].name
    const freshResponse = await this.groupResponsesService.update(groupId, {...response, tangerineModifiedByUserId})
    return freshResponse
  }

  // PATCH only: a GET would let a link or <img> on any same-site page spend the admin's cookie (run-4 #9).
  // The delete route had no caller and was removed.
  @Patch('patch/:groupId/:responseId')
  async patch(@Param('groupId') groupId:string, @Param('responseId') responseId:string,  @Req() request:Request) {
    const tangerineModifiedByUserId = request['user'].name
    const doc = await this.groupResponsesService.read(groupId, responseId)
    const freshResponse = await this.groupResponsesService.update(groupId, {...doc,...request['body'],tangerineModifiedByUserId})
    return request['body']
  }
}
