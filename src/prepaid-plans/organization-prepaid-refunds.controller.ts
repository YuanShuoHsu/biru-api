import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrderRefundDto } from '../ecpay/dto/order-refund.dto.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  CreatePrepaidRefundDto,
  PrepaidRefundPreviewDto,
  PrepaidRefundPreviewQueryDto,
} from './dto/prepaid-refund.dto.js';
import { PrepaidTicketRefundService } from './prepaid-ticket-refund.service.js';

@ApiTags('prepaid-plans')
@Controller('organizations/:organizationSlug/orders/:orderId/prepaid-refunds')
export class OrganizationPrepaidRefundsController {
  constructor(
    private readonly prepaidTicketRefundService: PrepaidTicketRefundService,
  ) {}

  @Get('preview')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: PrepaidRefundPreviewDto })
  @ApiOperation({ summary: '試算這筆預購券購買還能退多少，不會真的退券' })
  preview(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Query() { setNumbers }: PrepaidRefundPreviewQueryDto,
  ): Promise<PrepaidRefundPreviewDto> {
    return this.prepaidTicketRefundService.preview(
      organizationSlug,
      orderId,
      setNumbers,
    );
  }

  @Post()
  @Roles({ refund: ['create'] }, 'organizationSlug')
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
      '退掉這筆購買還沒用的預購券，可以只退其中幾組：付費的券依售價全退，同一組沒用的贈送券失效。款項已撥給店家的部分另列一筆 manual，由店家自行退給客人',
  })
  refund(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Body() dto: CreatePrepaidRefundDto,
    @Session() session: UserSession | null,
  ): Promise<OrderRefundDto[]> {
    return this.prepaidTicketRefundService.refund(
      organizationSlug,
      orderId,
      dto,
      session?.user.id,
    );
  }
}
