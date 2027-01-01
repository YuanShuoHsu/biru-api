import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { UserCouponResponseDto } from '../coupons/dto/coupon-response.dto.js';
import { RedeemPointsDto } from '../points/dto/redeem-points.dto.js';
import {
  type AuthenticatedTablet,
  CurrentTablet,
  RequireTablet,
} from '../tablets/tablet-device.guard.js';

import { TabletMemberBenefitsResponseDto } from './dto/tablet-member-benefits.dto.js';
import { TabletMemberBenefitsService } from './tablet-member-benefits.service.js';

@AllowAnonymous()
@ApiTags('member-barcodes')
@Controller('tablets/current/member-grants/:grantId')
export class TabletMemberGrantsController {
  constructor(private readonly benefitsService: TabletMemberBenefitsService) {}

  @Get('benefits')
  @RequireTablet('order')
  @ApiOkResponse({ type: TabletMemberBenefitsResponseDto })
  @ApiOperation({ summary: '以會員授權查詢該會員可用的優惠券與貓罐頭' })
  find(
    @CurrentTablet() tablet: AuthenticatedTablet,
    @Param('grantId') grantId: string,
  ): Promise<TabletMemberBenefitsResponseDto> {
    return this.benefitsService.find(tablet, grantId);
  }

  @Post('point-redemptions')
  @RequireTablet('order')
  @ApiCreatedResponse({ type: UserCouponResponseDto })
  @ApiOperation({ summary: '以會員授權用貓罐頭兌換這間門市可用的優惠券' })
  redeemPoints(
    @CurrentTablet() tablet: AuthenticatedTablet,
    @Param('grantId') grantId: string,
    @Body() dto: RedeemPointsDto,
  ): Promise<UserCouponResponseDto> {
    return this.benefitsService.redeemPoints(tablet, grantId, dto);
  }
}
