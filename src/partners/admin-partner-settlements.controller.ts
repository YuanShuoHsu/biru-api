import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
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

import {
  Audit,
  type AuditTarget,
} from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { csvFile } from '../reports/reports.controller.js';

import {
  PartnerSettlementDto,
  PartnerSettlementQueryDto,
  PayPartnerSettlementDto,
} from './dto/partner-settlement.dto.js';
import { PartnerSettlementsService } from './partner-settlements.service.js';

const SETTLEMENT_AUDIT: AuditTarget = {
  resource: 'partner',
  idSource: { param: 'settlementId' },
  via: { table: 'partnerSettlement', ownerColumn: 'partnerId' },
};

@ApiTags('partners')
@UseGuards(AdminGuard)
@Controller('partner-settlements')
export class AdminPartnerSettlementsController {
  constructor(
    private readonly partnerSettlementsService: PartnerSettlementsService,
  ) {}

  @Get()
  @ApiOperation({ summary: '查詢一年內各月的分潤結算' })
  @ApiOkResponse({ type: [PartnerSettlementDto] })
  findAll(
    @Query() { year }: PartnerSettlementQueryDto,
  ): Promise<PartnerSettlementDto[]> {
    return this.partnerSettlementsService.findAll(year);
  }

  @Get('export.csv')
  @ApiOperation({ summary: '匯出一年的分潤結算 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  export(
    @Query() { year }: PartnerSettlementQueryDto,
  ): Promise<StreamableFile> {
    return this.partnerSettlementsService
      .exportAll(year)
      .then((csv) => csvFile(csv, `partner-settlements-${year}.csv`));
  }

  @Get(':settlementId/items.csv')
  @ApiOperation({ summary: '匯出單期結算的訂單明細 CSV；扣回為負數' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportItems(
    @Param('settlementId') settlementId: string,
  ): Promise<StreamableFile> {
    return this.partnerSettlementsService
      .exportItems(settlementId)
      .then((csv) => csvFile(csv, 'partner-settlement-items.csv'));
  }

  @Put(':settlementId/payment')
  @Audit(SETTLEMENT_AUDIT)
  @ApiOperation({
    summary: '登記已付款，並依付款當月的費率定下扣繳稅額與補充保險費',
  })
  @ApiOkResponse({ type: PartnerSettlementDto })
  pay(
    @Param('settlementId') settlementId: string,
    @Body() { paidOn }: PayPartnerSettlementDto,
  ): Promise<PartnerSettlementDto> {
    return this.partnerSettlementsService.pay(settlementId, paidOn);
  }

  @Delete(':settlementId/payment')
  @Audit({ ...SETTLEMENT_AUDIT, action: 'update' })
  @ApiOperation({ summary: '取消登記付款' })
  @ApiOkResponse({ type: PartnerSettlementDto })
  cancelPayment(
    @Param('settlementId') settlementId: string,
  ): Promise<PartnerSettlementDto> {
    return this.partnerSettlementsService.cancelPayment(settlementId);
  }
}
