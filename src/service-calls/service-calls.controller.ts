import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import {
  IN_STORE_ORDER_THROTTLE,
  IN_STORE_READ_THROTTLE,
} from '../common/constants/throttle.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { ORDER_QR_SESSION_COOKIE } from '../orders/order-qr-token.js';

import {
  CreateServiceCallDto,
  ServiceCallResponseDto,
  TableServiceCallsResponseDto,
} from './dto/service-call.dto.js';
import { ServiceCallsService } from './service-calls.service.js';

const qrSessionOf = (req: Request) =>
  req.cookies?.[ORDER_QR_SESSION_COOKIE] as string | undefined;

@ApiTags('service-calls')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/service-calls')
export class ServiceCallsController {
  constructor(private readonly serviceCallsService: ServiceCallsService) {}

  @Get('table')
  @Throttle(IN_STORE_READ_THROTTLE)
  @AllowAnonymous()
  @ApiOkResponse({ type: TableServiceCallsResponseDto })
  @ApiOperation({ summary: '掃過桌上 QR code 的顧客查詢這張桌的呼叫' })
  findForTable(
    @Param('organizationSlug') organizationSlug: string,
    @Req() req: Request,
  ): Promise<TableServiceCallsResponseDto> {
    return this.serviceCallsService.findForTable(
      organizationSlug,
      qrSessionOf(req),
    );
  }

  @Post('table')
  @HttpCode(200)
  @Throttle(IN_STORE_ORDER_THROTTLE)
  @AllowAnonymous()
  @ApiOkResponse({ type: TableServiceCallsResponseDto })
  @ApiOperation({
    summary: '從桌邊呼叫店員',
    description:
      '桌號取自桌上 QR code 的簽章 cookie；同一桌同一種需求還沒結束時不會新增，只回傳目前狀態',
  })
  create(
    @Param('organizationSlug') organizationSlug: string,
    @Req() req: Request,
    @Body() { type }: CreateServiceCallDto,
  ): Promise<TableServiceCallsResponseDto> {
    return this.serviceCallsService.create(
      organizationSlug,
      qrSessionOf(req),
      type,
    );
  }

  @Get()
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: [ServiceCallResponseDto] })
  @ApiOperation({ summary: '門市還沒結束的桌邊呼叫，由舊到新' })
  findActive(
    @OrganizationId() organizationId: string,
  ): Promise<ServiceCallResponseDto[]> {
    return this.serviceCallsService.findActive(organizationId);
  }

  @Post(':serviceCallId/accept')
  @HttpCode(204)
  @Roles({ order: ['update'] }, 'organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({ summary: '接手桌邊呼叫' })
  accept(
    @OrganizationId() organizationId: string,
    @Param('serviceCallId') serviceCallId: string,
    @Session() { user }: UserSession,
  ): Promise<void> {
    return this.serviceCallsService.accept(
      organizationId,
      serviceCallId,
      user.id,
    );
  }

  @Post(':serviceCallId/complete')
  @HttpCode(204)
  @Roles({ order: ['update'] }, 'organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({ summary: '完成桌邊呼叫' })
  complete(
    @OrganizationId() organizationId: string,
    @Param('serviceCallId') serviceCallId: string,
    @Session() { user }: UserSession,
  ): Promise<void> {
    return this.serviceCallsService.complete(
      organizationId,
      serviceCallId,
      user.id,
    );
  }
}
