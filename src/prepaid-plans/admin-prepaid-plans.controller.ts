import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  CreatePrepaidPlanDto,
  UpdatePrepaidPlanDto,
} from './dto/create-prepaid-plan.dto.js';
import {
  PrepaidPlanListResponseDto,
  PrepaidPlanResponseDto,
} from './dto/prepaid-plan-response.dto.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';

@ApiTags('prepaid-plans')
@UseGuards(AdminGuard)
@Controller('prepaid-plans')
export class AdminPrepaidPlansController {
  constructor(private readonly prepaidPlansService: PrepaidPlansService) {}

  @Post()
  @Audit('prepaidPlan', { response: true })
  @ApiOperation({ summary: '建立寄杯與餐券方案' })
  create(@Body() dto: CreatePrepaidPlanDto): Promise<PrepaidPlanResponseDto> {
    return this.prepaidPlansService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: '查詢寄杯與餐券方案列表' })
  @ApiOkResponse({ type: PrepaidPlanListResponseDto })
  findAll(): Promise<PrepaidPlanListResponseDto> {
    return this.prepaidPlansService.findAll();
  }

  @Get(':prepaidPlanId')
  @ApiOperation({ summary: '查詢寄杯與餐券方案' })
  findOne(
    @Param('prepaidPlanId') prepaidPlanId: string,
  ): Promise<PrepaidPlanResponseDto> {
    return this.prepaidPlansService.findOne(prepaidPlanId);
  }

  @Patch(':prepaidPlanId')
  @Audit('prepaidPlan', { param: 'prepaidPlanId' })
  @ApiOperation({ summary: '更新寄杯與餐券方案；已售出的券不受影響' })
  update(
    @Param('prepaidPlanId') prepaidPlanId: string,
    @Body() dto: UpdatePrepaidPlanDto,
  ): Promise<PrepaidPlanResponseDto> {
    return this.prepaidPlansService.update(prepaidPlanId, dto);
  }

  @Delete(':prepaidPlanId')
  @Audit('prepaidPlan', { param: 'prepaidPlanId' })
  @ApiOperation({ summary: '刪除沒有人買過的寄杯與餐券方案' })
  remove(@Param('prepaidPlanId') prepaidPlanId: string): Promise<void> {
    return this.prepaidPlansService.remove(prepaidPlanId);
  }
}
