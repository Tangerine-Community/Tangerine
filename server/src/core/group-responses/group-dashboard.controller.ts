import { Controller, Get, Param, Query } from '@nestjs/common'
import { GroupResponsesService } from '../../shared/services/group-responses/group-responses.service'

// Run-5 #6: the group dashboard's read (was /api|/app/:groupId/responsesByMonthAndFormId). Its own
// controller only so core.module.ts can gate it on can_access_data OR can_access_dashboard; the read
// itself is GroupResponsesService, like every other response read.
@Controller('group-dashboard')
export class GroupDashboardController {
  constructor (private readonly groupResponsesService: GroupResponsesService) {}

  @Get('byMonthAndFormId/:groupId/:keys')
  async byMonthAndFormId (@Param('groupId') groupId, @Param('keys') keys, @Query('limit') limit, @Query('skip') skip) {
    return await this.groupResponsesService.byMonthAndFormId(groupId, keys, limit, skip)
  }
}
