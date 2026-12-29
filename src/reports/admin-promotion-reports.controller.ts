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

import {
  PromotionReportPageQueryDto,
  PromotionReportResponseDto,
} from './dto/promotion-report.dto.js';
import { ReportRangeQueryDto } from './dto/report-range-query.dto.js';
import { PromotionReportService } from './promotion-report.service.js';
import { ReportCsvService } from './report-csv.service.js';
import { csvFile } from './reports.controller.js';

@ApiTags('reports')
@UseGuards(AdminGuard)
@Controller('promotion-reports')
export class AdminPromotionReportsController {
  constructor(
    private readonly promotionReportService: PromotionReportService,
    private readonly reportCsvService: ReportCsvService,
  ) {}

  @Get()
  @ApiOperation({
    summary: '查詢品牌自動促銷報表：每個促銷的使用訂單數、折扣份數與折扣總額',
  })
  @ApiOkResponse({ type: PromotionReportResponseDto })
  find(
    @Query() query: PromotionReportPageQueryDto,
  ): Promise<PromotionReportResponseDto> {
    return this.promotionReportService.getPromotionReport(undefined, query);
  }

  @Get('export.csv')
  @ApiOperation({ summary: '匯出品牌自動促銷報表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  export(@Query() query: ReportRangeQueryDto): Promise<StreamableFile> {
    return this.reportCsvService
      .promotions(undefined, query)
      .then((csv) => csvFile(csv, 'promotion-report.csv'));
  }
}
