import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { hours, Throttle } from '@nestjs/throttler';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { HOURLY_THROTTLER } from '../common/constants/throttle.js';

import { BindReferralDto, MyReferralResponseDto } from './dto/referral.dto.js';
import { ReferralsService } from './referrals.service.js';

@ApiTags('referrals')
@Controller('users/me/referral')
export class MyReferralController {
  constructor(private readonly referralsService: ReferralsService) {}

  @Get()
  @ApiOperation({ summary: '我的推薦碼、推薦成果，以及能不能輸入推薦碼' })
  async getMine(
    @Session() session: UserSession,
  ): Promise<MyReferralResponseDto> {
    return { referral: await this.referralsService.getMine(session.user.id) };
  }

  @Post()
  @HttpCode(204)
  @Throttle({ [HOURLY_THROTTLER]: { limit: 30, ttl: hours(1) } })
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '輸入推薦碼，拿到首單券',
    description: '還沒有完成首次消費的會員可以綁定一次，綁定後不能更換',
  })
  bind(
    @Session() session: UserSession,
    @Body() { code }: BindReferralDto,
  ): Promise<void> {
    return this.referralsService.bind(session.user.id, code);
  }
}
