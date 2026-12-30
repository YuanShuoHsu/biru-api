import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  PartnerReportDto,
  PartnerReportQueryDto,
} from './dto/partner-report.dto.js';
import { PartnerReportsService } from './partner-reports.service.js';

@ApiTags('partners')
@UseGuards(AdminGuard)
@Controller('partner-reports')
export class AdminPartnerReportsController {
  constructor(private readonly partnerReportsService: PartnerReportsService) {}

  @Get()
  @ApiOperation({ summary: '查詢各合作對象當月的成效' })
  @ApiOkResponse({ type: PartnerReportDto })
  getReport(
    @Query() { month }: PartnerReportQueryDto,
  ): Promise<PartnerReportDto> {
    return this.partnerReportsService.getReport(month);
  }
}
