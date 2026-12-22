import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminGuard } from '../common/guards/admin.guard.js';

import { ConfirmRuleSetDto } from './dto/confirm-rule-set.dto.js';
import {
  PayrollRuleIngestResponseDto,
  PayrollRuleSetResponseDto,
} from './dto/payroll-rule-set-response.dto.js';
import { RuleSetPeriodParamDto } from './dto/rule-set-period-param.dto.js';
import { PayrollRulesService } from './payroll-rules.service.js';

@ApiTags('payroll')
@UseGuards(AdminGuard)
@Controller('payroll/rule-sets')
export class AdminPayrollRulesController {
  constructor(private readonly payrollRulesService: PayrollRulesService) {}

  @Get()
  @ApiOperation({ summary: '投保級距與費率版本清單' })
  list(): Promise<PayrollRuleSetResponseDto[]> {
    return this.payrollRulesService.list();
  }

  @Post('ingest')
  @ApiOperation({ summary: '從政府開放資料更新投保級距與國定假日' })
  async ingest(): Promise<PayrollRuleIngestResponseDto> {
    const result = await this.payrollRulesService.ingest();
    const { written: holidayYears, missing: missingHolidayYears } =
      await this.payrollRulesService.ingestHolidays();

    return { ...result, holidayYears, missingHolidayYears };
  }

  @Patch(':effectiveFrom')
  @ApiOperation({ summary: '依官方公告確認每小時最低工資' })
  confirm(
    @Param() { effectiveFrom }: RuleSetPeriodParamDto,
    @Body() dto: ConfirmRuleSetDto,
  ): Promise<PayrollRuleSetResponseDto> {
    return this.payrollRulesService.confirm(effectiveFrom, dto);
  }
}
