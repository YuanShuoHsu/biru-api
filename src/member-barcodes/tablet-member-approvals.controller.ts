import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import {
  IN_STORE_ORDER_THROTTLE,
  IN_STORE_READ_THROTTLE,
} from '../common/constants/throttle.js';
import {
  type AuthenticatedTablet,
  CurrentTablet,
  RequireTablet,
} from '../tablets/tablet-device.guard.js';

import { MemberGrantCartDto } from './dto/member-barcode.dto.js';
import {
  TabletMemberApprovalResponseDto,
  TabletMemberApprovalStatusResponseDto,
} from './dto/tablet-member-approval.dto.js';
import { TabletMemberApprovalsService } from './tablet-member-approvals.service.js';

@AllowAnonymous()
@ApiTags('member-barcodes')
@Controller('tablets/current/member-approvals')
export class TabletMemberApprovalsController {
  constructor(
    private readonly approvalsService: TabletMemberApprovalsService,
  ) {}

  @Post()
  @RequireTablet('order')
  @Throttle(IN_STORE_ORDER_THROTTLE)
  @ApiCreatedResponse({ type: TabletMemberApprovalResponseDto })
  @ApiOperation({
    summary: '點餐平板產生 QR code，讓會員用自己的手機核准目前的購物車',
  })
  create(
    @CurrentTablet() tablet: AuthenticatedTablet,
    @Body() cart: MemberGrantCartDto,
  ): Promise<TabletMemberApprovalResponseDto> {
    return this.approvalsService.create(tablet.id, cart);
  }

  @Get(':approvalId')
  @RequireTablet('order')
  @Throttle(IN_STORE_READ_THROTTLE)
  @ApiOkResponse({ type: TabletMemberApprovalStatusResponseDto })
  @ApiOperation({ summary: '點餐平板輪詢會員是否已在手機上核准' })
  status(
    @CurrentTablet() tablet: AuthenticatedTablet,
    @Param('approvalId') approvalId: string,
  ): Promise<TabletMemberApprovalStatusResponseDto> {
    return this.approvalsService.status(tablet.id, approvalId);
  }
}
