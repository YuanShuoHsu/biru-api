import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';

import {
  MyPrepaidPurchaseResponseDto,
  PrepaidPurchasePauseDto,
} from './dto/prepaid-plan-response.dto.js';
import {
  CreateMyPrepaidRefundDto,
  MyPrepaidRefundDto,
  PrepaidRefundPreviewDto,
  PrepaidRefundPreviewQueryDto,
} from './dto/prepaid-refund.dto.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';
import { PrepaidSelfRefundService } from './prepaid-self-refund.service.js';

@ApiTags('prepaid-plans')
@Controller('users/me/prepaid-purchases')
export class MyPrepaidPurchasesController {
  constructor(
    private readonly prepaidPlansService: PrepaidPlansService,
    private readonly prepaidSelfRefundService: PrepaidSelfRefundService,
  ) {}

  @Get()
  @ApiOperation({ summary: '我買的寄杯與餐券與每張券的狀態' })
  findMine(
    @Session() session: UserSession,
  ): Promise<MyPrepaidPurchaseResponseDto[]> {
    return this.prepaidPlansService.findMine(session.user.id);
  }

  @Get('pause')
  @ApiOkResponse({ type: PrepaidPurchasePauseDto })
  @ApiOperation({ summary: '我現在是不是暫停購買寄杯與餐券' })
  findPause(@Session() session: UserSession): Promise<PrepaidPurchasePauseDto> {
    return this.prepaidPlansService.findPause(session.user.id);
  }

  @Get(':orderId/refunds/preview')
  @ApiOkResponse({ type: PrepaidRefundPreviewDto })
  @ApiOperation({ summary: '試算自己這筆購買還能退多少，不會真的退券' })
  previewRefund(
    @Param('orderId') orderId: string,
    @Query() { setNumbers }: PrepaidRefundPreviewQueryDto,
    @Session() session: UserSession,
  ): Promise<PrepaidRefundPreviewDto> {
    return this.prepaidSelfRefundService.preview(
      orderId,
      session.user.id,
      setNumbers,
    );
  }

  @Post(':orderId/refunds')
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 10, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 30, ttl: hours(1) },
  })
  @ApiCreatedResponse({ type: MyPrepaidRefundDto })
  @ApiOperation({
    summary:
      '退掉自己還沒用的寄杯與餐券，款項退回付款的信用卡；款項已撥給品牌的（manualAmount）要由品牌處理，不能自行退',
  })
  refund(
    @Param('orderId') orderId: string,
    @Body() dto: CreateMyPrepaidRefundDto,
    @Session() session: UserSession,
  ): Promise<MyPrepaidRefundDto> {
    return this.prepaidSelfRefundService.refund(orderId, session.user.id, dto);
  }
}
