import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { REFERRAL_SETTING_ID } from '../db/schema/referrals.js';

import {
  ReferralSettingDto,
  UpdateReferralSettingDto,
} from './dto/referral-setting.dto.js';
import {
  ReferralReportDto,
  ReferralReportQueryDto,
} from './dto/referral.dto.js';
import { ReferralReportsService } from './referral-reports.service.js';
import { ReferralSettingsService } from './referral-settings.service.js';

@ApiTags('referrals')
@UseGuards(AdminGuard)
@Controller()
export class AdminReferralsController {
  constructor(
    private readonly referralReportsService: ReferralReportsService,
    private readonly referralSettingsService: ReferralSettingsService,
  ) {}

  @Get('referral-settings')
  @ApiOperation({ summary: '推薦好友的設定' })
  @ApiOkResponse({ type: ReferralSettingDto })
  getSettings(): Promise<ReferralSettingDto> {
    return this.referralSettingsService.get();
  }

  @Put('referral-settings')
  @Audit('referralSetting', { id: REFERRAL_SETTING_ID })
  @ApiOperation({
    summary: '設定推薦好友；獎勵的改動只影響之後取餐的首單',
  })
  @ApiOkResponse({ type: ReferralSettingDto })
  updateSettings(
    @Body() dto: UpdateReferralSettingDto,
  ): Promise<ReferralSettingDto> {
    return this.referralSettingsService.update(dto);
  }

  @Get('referral-reports')
  @ApiOperation({ summary: '全品牌當月的推薦成果與獎勵成本' })
  @ApiOkResponse({ type: ReferralReportDto })
  getReport(
    @Query() { month }: ReferralReportQueryDto,
  ): Promise<ReferralReportDto> {
    return this.referralReportsService.getReport(month);
  }
}
