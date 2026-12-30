import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { DINING_RULES_ID } from '../db/schema/menus.js';

import { DiningRulesService } from './dining-rules.service.js';
import {
  DiningRulesDto,
  UpdateDiningRulesDto,
} from './dto/dining-rules.dto.js';

@ApiTags('menus')
@UseGuards(AdminGuard)
@Controller('dining-rules')
export class DiningRulesController {
  constructor(private readonly diningRulesService: DiningRulesService) {}

  @Get()
  @ApiOperation({ summary: '品牌的用餐須知，各門市預設使用' })
  @ApiOkResponse({ type: DiningRulesDto })
  find(): Promise<DiningRulesDto> {
    return this.diningRulesService.find();
  }

  @Patch()
  @Audit('diningRules', { id: DINING_RULES_ID })
  @ApiOperation({
    summary: '修改品牌的用餐須知',
    description: '自己寫用餐須知的門市不受影響',
  })
  @ApiOkResponse({ type: DiningRulesDto })
  update(@Body() dto: UpdateDiningRulesDto): Promise<DiningRulesDto> {
    return this.diningRulesService.update(dto);
  }
}
