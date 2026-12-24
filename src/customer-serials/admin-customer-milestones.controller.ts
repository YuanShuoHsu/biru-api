import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminGuard } from '../common/guards/admin.guard.js';

import { CustomerMilestonesService } from './customer-milestones.service.js';
import { CustomerMilestoneRecordDto } from './dto/customer-milestone.dto.js';

@ApiTags('customer-serials')
@UseGuards(AdminGuard)
@Controller('customer-milestones')
export class AdminCustomerMilestonesController {
  constructor(
    private readonly customerMilestonesService: CustomerMilestonesService,
  ) {}

  @Get()
  @ApiOperation({ summary: '全品牌與所有門市的里程碑紀錄' })
  @ApiOkResponse({ type: [CustomerMilestoneRecordDto] })
  list(): Promise<CustomerMilestoneRecordDto[]> {
    return this.customerMilestonesService.listRecords(null);
  }
}
