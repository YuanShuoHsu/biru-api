import {
  Controller,
  Get,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';

import { AdminGuard } from '../common/guards/admin.guard.js';

import { CustomerReportService } from './customer-report.service.js';
import {
  CustomerReportPageQueryDto,
  CustomerReportQueryDto,
  CustomerReportResponseDto,
} from './dto/customer-report.dto.js';
import { ReportCsvService } from './report-csv.service.js';
import { csvFile } from './reports.controller.js';

@ApiTags('reports')
@UseGuards(AdminGuard)
@Controller('customer-reports')
export class AdminCustomerReportsController {
  constructor(
    private readonly customerReportService: CustomerReportService,
    private readonly reportCsvService: ReportCsvService,
  ) {}

  @Get()
  @ApiOperation({ summary: '查詢品牌顧客排行：淨消費金額與來店天數的名次' })
  @ApiOkResponse({ type: CustomerReportResponseDto })
  find(
    @Query() query: CustomerReportPageQueryDto,
  ): Promise<CustomerReportResponseDto> {
    return this.customerReportService.getCustomerReport(undefined, query);
  }

  @Get('export.csv')
  @ApiOperation({ summary: '匯出品牌顧客排行 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  export(@Query() query: CustomerReportQueryDto): Promise<StreamableFile> {
    return this.reportCsvService
      .customers(undefined, query)
      .then((csv) => csvFile(csv, 'customer-report.csv'));
  }
}
