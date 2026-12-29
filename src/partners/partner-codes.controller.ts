import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';
import { UserCouponResponseDto } from '../coupons/dto/coupon-response.dto.js';

import { PublicPartnerCodeDto } from './dto/partner-code.dto.js';
import { PartnerCodesService } from './partner-codes.service.js';

@ApiTags('partner-codes')
@Throttle({
  [ANONYMOUS_THROTTLER]: { limit: 20, ttl: minutes(1) },
  [HOURLY_THROTTLER]: { limit: 100, ttl: hours(1) },
})
@Controller('partner-codes/:code')
export class PartnerCodesController {
  constructor(private readonly partnerCodesService: PartnerCodesService) {}

  @Get()
  @AllowAnonymous()
  @ApiOperation({
    summary: '合作連結的優惠，以及登入的會員現在能不能領取（公開）',
  })
  findPublic(
    @Param('code') code: string,
    @Session() session: UserSession | null,
  ): Promise<PublicPartnerCodeDto> {
    return this.partnerCodesService.findPublic(code, session?.user.id ?? null);
  }

  @Post('clicks')
  @AllowAnonymous()
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: '記錄打開合作連結一次（公開）' })
  recordClick(@Param('code') code: string): Promise<void> {
    return this.partnerCodesService.recordClick(code);
  }

  @Post('claim')
  @ApiOperation({ summary: '把合作碼的優惠領進「我的優惠券」' })
  claim(
    @Param('code') code: string,
    @Session() session: UserSession,
  ): Promise<UserCouponResponseDto> {
    return this.partnerCodesService.claim(code, session.user.id);
  }
}
