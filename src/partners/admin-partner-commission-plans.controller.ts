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
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  CreatePartnerCommissionPlanDto,
  PartnerCommissionPlanDto,
  UpdatePartnerCommissionPlanDto,
} from './dto/partner-commission-plan.dto.js';
import { PartnerCommissionPlansService } from './partner-commission-plans.service.js';

@ApiTags('partners')
@UseGuards(AdminGuard)
@Controller('partner-commission-plans')
export class AdminPartnerCommissionPlansController {
  constructor(private readonly plansService: PartnerCommissionPlansService) {}

  @Post()
  @Audit('partnerCommissionPlan', { response: true })
  @ApiOperation({ summary: '建立分潤方案' })
  @ApiCreatedResponse({ type: PartnerCommissionPlanDto })
  create(
    @Body() dto: CreatePartnerCommissionPlanDto,
  ): Promise<PartnerCommissionPlanDto> {
    return this.plansService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: '查詢分潤方案' })
  @ApiOkResponse({ type: [PartnerCommissionPlanDto] })
  findAll(): Promise<PartnerCommissionPlanDto[]> {
    return this.plansService.findAll();
  }

  @Patch(':partnerCommissionPlanId')
  @Audit('partnerCommissionPlan', { param: 'partnerCommissionPlanId' })
  @ApiOperation({ summary: '更新分潤方案；只影響之後的訂單' })
  @ApiOkResponse({ type: PartnerCommissionPlanDto })
  update(
    @Param('partnerCommissionPlanId') partnerCommissionPlanId: string,
    @Body() dto: UpdatePartnerCommissionPlanDto,
  ): Promise<PartnerCommissionPlanDto> {
    return this.plansService.update(partnerCommissionPlanId, dto);
  }

  @Delete(':partnerCommissionPlanId')
  @Audit('partnerCommissionPlan', { param: 'partnerCommissionPlanId' })
  @ApiOperation({ summary: '刪除分潤方案；有合作對象套用時不能刪除' })
  remove(
    @Param('partnerCommissionPlanId') partnerCommissionPlanId: string,
  ): Promise<void> {
    return this.plansService.remove(partnerCommissionPlanId);
  }
}
