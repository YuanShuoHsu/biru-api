import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  PartnerReportQueryDto,
  PartnerStoreReportDto,
} from './dto/partner-report.dto.js';
import { PartnerReportsService } from './partner-reports.service.js';

@ApiTags('partners')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/partner-reports')
export class OrganizationPartnerReportsController {
  constructor(private readonly partnerReportsService: PartnerReportsService) {}

  @Get()
  @Roles({ customerReport: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '門市當月各合作對象帶來的訂單、營收與分潤' })
  @ApiOkResponse({ type: PartnerStoreReportDto })
  getReport(
    @OrganizationId() organizationId: string,
    @Query() { month }: PartnerReportQueryDto,
  ): Promise<PartnerStoreReportDto> {
    return this.partnerReportsService.getStoreReport(organizationId, month);
  }
}
