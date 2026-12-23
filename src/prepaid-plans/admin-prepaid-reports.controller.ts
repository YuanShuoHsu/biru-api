import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminGuard } from '../common/guards/admin.guard.js';
import { PointReportQueryDto } from '../points/dto/point-report.dto.js';

import { PrepaidReportResponseDto } from './dto/prepaid-report.dto.js';
import { PrepaidReportsService } from './prepaid-reports.service.js';

@ApiTags('prepaid-plans')
@UseGuards(AdminGuard)
@Controller('prepaid-reports')
export class AdminPrepaidReportsController {
  constructor(private readonly prepaidReportsService: PrepaidReportsService) {}

  @Get()
  @ApiOperation({
    summary: '各門市當月預購券的銷售、兌換、退券與月底未兌換的面額',
  })
  @ApiOkResponse({ type: PrepaidReportResponseDto })
  getReport(
    @Query() { month }: PointReportQueryDto,
  ): Promise<PrepaidReportResponseDto> {
    return this.prepaidReportsService.getReport(month);
  }
}
