import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  PrepaidPurchaseListResponseDto,
  PrepaidPurchaseQueryDto,
  PurchasedPrepaidTicketDto,
} from './dto/prepaid-purchase.dto.js';
import { PrepaidPurchasesService } from './prepaid-purchases.service.js';

@ApiTags('prepaid-plans')
@UseGuards(AdminGuard)
@Controller('prepaid-purchases')
export class AdminPrepaidPurchasesController {
  constructor(
    private readonly prepaidPurchasesService: PrepaidPurchasesService,
  ) {}

  @Get()
  @ApiOperation({ summary: '查詢所有會員買過的寄杯與餐券' })
  @ApiOkResponse({ type: PrepaidPurchaseListResponseDto })
  findAll(
    @Query() query: PrepaidPurchaseQueryDto,
  ): Promise<PrepaidPurchaseListResponseDto> {
    return this.prepaidPurchasesService.findAll(null, query);
  }

  @Get(':orderId/tickets')
  @ApiOperation({ summary: '查詢一筆購買的每張券與兌換紀錄' })
  @ApiOkResponse({ type: [PurchasedPrepaidTicketDto] })
  findTickets(
    @Param('orderId') orderId: string,
  ): Promise<PurchasedPrepaidTicketDto[]> {
    return this.prepaidPurchasesService.findTickets(null, orderId);
  }
}
