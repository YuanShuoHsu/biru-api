import { Body, Controller, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { IN_STORE_ORDER_THROTTLE } from '../common/constants/throttle.js';
import {
  type AuthenticatedTablet,
  CurrentTablet,
  RequireTablet,
} from '../tablets/tablet-device.guard.js';

import {
  RedeemMemberBarcodeDto,
  TabletMemberGrantResponseDto,
} from './dto/member-barcode.dto.js';
import { MemberBarcodesService } from './member-barcodes.service.js';

@AllowAnonymous()
@ApiTags('member-barcodes')
@Controller('tablets/current/member-barcode-redemptions')
export class MemberBarcodeRedemptionsController {
  constructor(private readonly memberBarcodesService: MemberBarcodesService) {}

  @Post()
  @RequireTablet('order')
  @Throttle(IN_STORE_ORDER_THROTTLE)
  @ApiCreatedResponse({ type: TabletMemberGrantResponseDto })
  @ApiOperation({
    summary: '點餐平板核銷會員條碼，取得只能用在目前購物車的會員授權',
  })
  redeem(
    @CurrentTablet() tablet: AuthenticatedTablet,
    @Body() dto: RedeemMemberBarcodeDto,
  ): Promise<TabletMemberGrantResponseDto> {
    return this.memberBarcodesService.redeem(tablet, dto);
  }
}
