import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { PREPAID_SETTING_ID } from '../db/schema/prepaid-plans.js';

import {
  PrepaidSettingResponseDto,
  UpdatePrepaidSettingDto,
} from './dto/prepaid-setting.dto.js';
import { PrepaidSettingsService } from './prepaid-settings.service.js';

@ApiTags('prepaid-plans')
@UseGuards(AdminGuard)
@Controller('prepaid-settings')
export class AdminPrepaidSettingsController {
  constructor(
    private readonly prepaidSettingsService: PrepaidSettingsService,
  ) {}

  @Get()
  @ApiOperation({ summary: '寄杯與餐券的販售設定' })
  @ApiOkResponse({ type: PrepaidSettingResponseDto })
  get(): Promise<PrepaidSettingResponseDto> {
    return this.prepaidSettingsService.get();
  }

  @Patch()
  @Audit('prepaidSetting', { id: PREPAID_SETTING_ID })
  @ApiOperation({ summary: '設定寄杯與餐券由哪間門市開立發票' })
  @ApiOkResponse({ type: PrepaidSettingResponseDto })
  update(
    @Body() dto: UpdatePrepaidSettingDto,
  ): Promise<PrepaidSettingResponseDto> {
    return this.prepaidSettingsService.update(dto);
  }
}
