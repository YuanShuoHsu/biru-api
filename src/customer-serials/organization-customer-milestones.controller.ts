import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { CustomerMilestonesService } from './customer-milestones.service.js';
import { CustomerMilestoneRecordDto } from './dto/customer-milestone.dto.js';

@ApiTags('customer-serials')
@Controller('organizations/:organizationSlug/customer-milestones')
export class OrganizationCustomerMilestonesController {
  constructor(
    private readonly customerMilestonesService: CustomerMilestonesService,
  ) {}

  @Get()
  @Roles({ customerReport: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '門市的里程碑紀錄，含在這間門市達到的全品牌里程碑',
  })
  @ApiOkResponse({ type: [CustomerMilestoneRecordDto] })
  list(
    @OrganizationId() organizationId: string,
  ): Promise<CustomerMilestoneRecordDto[]> {
    return this.customerMilestonesService.listRecords(organizationId);
  }
}
