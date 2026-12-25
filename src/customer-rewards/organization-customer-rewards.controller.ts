import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { CustomerRewardSettingsService } from './customer-reward-settings.service.js';
import {
  CustomerRewardSettingDto,
  UpdateCustomerRewardSettingDto,
} from './dto/customer-reward-setting.dto.js';

@ApiTags('customer-rewards')
@Controller('organizations/:organizationSlug/customer-rewards')
export class OrganizationCustomerRewardsController {
  constructor(
    private readonly customerRewardSettingsService: CustomerRewardSettingsService,
  ) {}

  @Get()
  @Roles({ customerReward: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '門市排行榜與里程碑的獎勵設定' })
  @ApiOkResponse({ type: CustomerRewardSettingDto })
  get(
    @OrganizationId() organizationId: string,
  ): Promise<CustomerRewardSettingDto> {
    return this.customerRewardSettingsService.get(organizationId);
  }

  @Put()
  @Roles({ customerReward: ['update'] }, 'organizationSlug')
  @Audit(
    {
      resource: 'customerRewardSetting',
      idSource: { column: 'organizationId', organization: true },
    },
    {
      resource: 'customerRewardSetting',
      idSource: { column: 'settingId', organization: true },
      via: { table: 'customerReward', ownerColumn: 'settingId' },
    },
  )
  @ApiOperation({
    summary: '整份取代門市的獎勵設定；只影響之後的結算與里程碑',
  })
  @ApiOkResponse({ type: CustomerRewardSettingDto })
  update(
    @OrganizationId() organizationId: string,
    @Body() dto: UpdateCustomerRewardSettingDto,
  ): Promise<CustomerRewardSettingDto> {
    return this.customerRewardSettingsService.update(organizationId, dto);
  }
}
