import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  PrepaidPurchaseListResponseDto,
  PrepaidPurchaseQueryDto,
  PurchasedPrepaidTicketDto,
} from './dto/prepaid-purchase.dto.js';
import { PrepaidPurchasesService } from './prepaid-purchases.service.js';

@ApiTags('prepaid-plans')
@Controller('organizations/:organizationSlug/prepaid-purchases')
export class OrganizationPrepaidPurchasesController {
  constructor(
    private readonly prepaidPurchasesService: PrepaidPurchasesService,
  ) {}

  @Get()
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢在本店用過的會員寄杯與餐券' })
  @ApiOkResponse({ type: PrepaidPurchaseListResponseDto })
  findAll(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: PrepaidPurchaseQueryDto,
  ): Promise<PrepaidPurchaseListResponseDto> {
    return this.prepaidPurchasesService.findAll(organizationSlug, query);
  }

  @Get(':orderId/tickets')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '一筆寄杯與餐券購買的每張券與兌換紀錄' })
  @ApiOkResponse({ type: [PurchasedPrepaidTicketDto] })
  findTickets(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
  ): Promise<PurchasedPrepaidTicketDto[]> {
    return this.prepaidPurchasesService.findTickets(organizationSlug, orderId);
  }
}
