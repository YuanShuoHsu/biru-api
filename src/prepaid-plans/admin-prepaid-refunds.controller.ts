import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { OrderRefundDto } from '../ecpay/dto/order-refund.dto.js';

import {
  CreatePrepaidRefundDto,
  PrepaidRefundPreviewDto,
  PrepaidRefundPreviewQueryDto,
} from './dto/prepaid-refund.dto.js';
import { PrepaidTicketRefundService } from './prepaid-ticket-refund.service.js';

@ApiTags('prepaid-plans')
@UseGuards(AdminGuard)
@Controller('prepaid-purchases/:orderId/refunds')
export class AdminPrepaidRefundsController {
  constructor(
    private readonly prepaidTicketRefundService: PrepaidTicketRefundService,
  ) {}

  @Get('preview')
  @ApiOkResponse({ type: PrepaidRefundPreviewDto })
  @ApiOperation({ summary: '試算這筆寄杯與餐券購買還能退多少，不會真的退券' })
  preview(
    @Param('orderId') orderId: string,
    @Query() { setNumbers }: PrepaidRefundPreviewQueryDto,
  ): Promise<PrepaidRefundPreviewDto> {
    return this.prepaidTicketRefundService.preview(orderId, setNumbers);
  }

  @Post()
  @Audit(
    { resource: 'order', idSource: { param: 'orderId' } },
    {
      resource: 'order',
      idSource: { column: 'orderId', param: 'orderId' },
      via: { table: 'refund', ownerColumn: 'orderId' },
    },
    { resource: 'invoice', idSource: { column: 'orderId', param: 'orderId' } },
  )
  @ApiCreatedResponse({ type: [OrderRefundDto] })
  @ApiOperation({
    summary:
      '退掉這筆購買還沒用的寄杯與餐券，可以只退其中幾組：付費的券依售價全退，同一組沒用的贈送券失效。款項已撥給品牌的部分另列一筆 manual，由品牌自行退給顧客',
  })
  refund(
    @Param('orderId') orderId: string,
    @Body() dto: CreatePrepaidRefundDto,
    @Session() session: UserSession | null,
  ): Promise<OrderRefundDto[]> {
    return this.prepaidTicketRefundService.refund(
      orderId,
      dto,
      session?.user.id,
    );
  }
}
