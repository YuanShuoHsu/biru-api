import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';

import { PublicReferralDto, ReferralOfferDto } from './dto/referral.dto.js';
import { ReferralsService } from './referrals.service.js';

@ApiTags('referrals')
@Controller('referrals')
export class ReferralsController {
  constructor(private readonly referralsService: ReferralsService) {}

  @Get()
  @AllowAnonymous()
  @ApiOperation({ summary: '現在輸入推薦碼會拿到的首單券（公開）' })
  async findOffer(): Promise<ReferralOfferDto> {
    return { coupon: await this.referralsService.findOfferedCoupon() };
  }

  @Get(':code')
  @AllowAnonymous()
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 20, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 100, ttl: hours(1) },
  })
  @ApiOperation({ summary: '推薦碼是誰的，以及綁定會拿到的首單券（公開）' })
  findPublic(@Param('code') code: string): Promise<PublicReferralDto> {
    return this.referralsService.findPublic(code);
  }
}
