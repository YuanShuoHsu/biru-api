import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { BRAND_REWARD_SETTING_ID } from '../db/schema/customer-rewards.js';

import { CustomerRewardSettingsService } from './customer-reward-settings.service.js';
import {
  CustomerRewardSettingDto,
  UpdateCustomerRewardSettingDto,
} from './dto/customer-reward-setting.dto.js';

@ApiTags('customer-rewards')
@UseGuards(AdminGuard)
@Controller('customer-rewards')
export class AdminCustomerRewardsController {
  constructor(
    private readonly customerRewardSettingsService: CustomerRewardSettingsService,
  ) {}

  @Get()
  @ApiOperation({ summary: '全品牌排行榜與里程碑的獎勵設定' })
  @ApiOkResponse({ type: CustomerRewardSettingDto })
  get(): Promise<CustomerRewardSettingDto> {
    return this.customerRewardSettingsService.get(null);
  }

  @Put()
  @Audit(
    {
      resource: 'customerRewardSetting',
      idSource: { id: BRAND_REWARD_SETTING_ID },
    },
    {
      resource: 'customerRewardSetting',
      idSource: { column: 'settingId', id: BRAND_REWARD_SETTING_ID },
      via: { table: 'customerReward', ownerColumn: 'settingId' },
    },
  )
  @ApiOperation({
    summary: '整份取代全品牌的獎勵設定；只影響之後的結算與里程碑',
  })
  @ApiOkResponse({ type: CustomerRewardSettingDto })
  update(
    @Body() dto: UpdateCustomerRewardSettingDto,
  ): Promise<CustomerRewardSettingDto> {
    return this.customerRewardSettingsService.update(null, dto);
  }
}
