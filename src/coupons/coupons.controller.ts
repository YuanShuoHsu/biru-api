import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import type { Auth } from '../auth/index.js';
import { canSignAsUser } from '../auth/login-method.js';
import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';
import { TABLET_DEVICE_COOKIE } from '../tablets/tablet-credentials.js';
import {
  type PairedTablet,
  TabletsService,
} from '../tablets/tablets.service.js';

import { CouponsService } from './coupons.service.js';
import {
  AvailableCouponDto,
  ClaimableCouponDto,
  UserCouponResponseDto,
} from './dto/coupon-response.dto.js';
import {
  SuggestNewCustomerOfferDto,
  SuggestNewCustomerOfferResponseDto,
} from './dto/suggest-new-customer-offer.dto.js';
import {
  ValidateCouponDto,
  ValidateCouponResponseDto,
} from './dto/validate-coupon.dto.js';

@ApiTags('coupons')
@Controller('organizations/:organizationSlug/coupons')
export class CouponsController {
  constructor(
    private readonly couponsService: CouponsService,
    private readonly tabletsService: TabletsService,
  ) {}

  @Post('validate')
  @AllowAnonymous()
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiOperation({ summary: '驗證優惠碼' })
  async validate(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: ValidateCouponDto,
    @Session() session: UserSession | null,
    @Req() req: Request,
  ): Promise<ValidateCouponResponseDto> {
    return this.couponsService.validate(
      organizationSlug,
      dto,
      session?.user.id || null,
      await this.findGrantTablet(dto, req),
    );
  }

  @Post('new-customer-suggestion')
  @AllowAnonymous()
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiOperation({ summary: '結帳頁預設選用的新客優惠' })
  async suggestNewCustomerOffer(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: SuggestNewCustomerOfferDto,
    @Session() session: UserSession<Auth> | null,
    @Req() req: Request,
  ): Promise<SuggestNewCustomerOfferResponseDto> {
    return this.couponsService.suggestNewCustomerOffer(
      organizationSlug,
      dto,
      session?.user.id || null,
      await this.findGrantTablet(dto, req),
      canSignAsUser(session),
    );
  }

  @Get('available')
  @AllowAnonymous()
  @ApiOperation({ summary: '結帳頁可用券（公開券＋錢包未用券）' })
  getAvailable(
    @Param('organizationSlug') organizationSlug: string,
    @Session() session: UserSession | null,
  ): Promise<AvailableCouponDto[]> {
    return this.couponsService.getAvailable(
      organizationSlug,
      session?.user.id || null,
    );
  }

  @Get('claimable')
  @AllowAnonymous()
  @ApiOperation({ summary: '店家頁可領券' })
  getClaimable(
    @Param('organizationSlug') organizationSlug: string,
    @Session() session: UserSession | null,
  ): Promise<ClaimableCouponDto[]> {
    return this.couponsService.getClaimable(
      organizationSlug,
      session?.user.id || null,
    );
  }

  @Get('mine')
  @ApiOperation({ summary: '我的優惠券（錢包）' })
  getMine(
    @Param('organizationSlug') organizationSlug: string,
    @Session() session: UserSession,
  ): Promise<UserCouponResponseDto[]> {
    return this.couponsService.getMine(organizationSlug, session.user.id);
  }

  private async findGrantTablet(
    { memberGrantId }: Pick<ValidateCouponDto, 'memberGrantId'>,
    req: Request,
  ): Promise<PairedTablet | null> {
    return memberGrantId
      ? this.tabletsService.findByCredential(
          req.cookies?.[TABLET_DEVICE_COOKIE],
        )
      : null;
  }
}
