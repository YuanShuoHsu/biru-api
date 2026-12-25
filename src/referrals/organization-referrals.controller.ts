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
  ReferralReportQueryDto,
  ReferralStoreReportDto,
} from './dto/referral.dto.js';
import { ReferralReportsService } from './referral-reports.service.js';

@ApiTags('referrals')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/referral-reports')
export class OrganizationReferralsController {
  constructor(
    private readonly referralReportsService: ReferralReportsService,
  ) {}

  @Get()
  @Roles({ customerReport: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '門市當月的推薦首單與折掉的金額' })
  @ApiOkResponse({ type: ReferralStoreReportDto })
  getReport(
    @OrganizationId() organizationId: string,
    @Query() { month }: ReferralReportQueryDto,
  ): Promise<ReferralStoreReportDto> {
    return this.referralReportsService.getStoreReport(organizationId, month);
  }
}
