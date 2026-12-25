import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { OrganizationMember } from '../menus/decorators/roles.decorator.js';

import { ChecklistRunCsvService } from './checklist-run-csv.service.js';
import { ChecklistRunsService } from './checklist-runs.service.js';
import {
  ChecklistRunDto,
  ChecklistRunExportQueryDto,
  ChecklistRunListResponseDto,
  ChecklistRunQueryDto,
  FillChecklistItemDto,
} from './dto/checklist-run.dto.js';

@ApiTags('checklists')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/checklists')
export class ChecklistRunsController {
  constructor(
    private readonly runCsvService: ChecklistRunCsvService,
    private readonly runsService: ChecklistRunsService,
  ) {}

  @Get('today')
  @OrganizationMember('organizationSlug')
  @ApiOkResponse({ isArray: true, type: ChecklistRunDto })
  @ApiOperation({
    summary: '今天各啟用範本的檢查表與完成狀況；門市第一次讀取時建立預設範本',
  })
  today(@OrganizationId() organizationId: string): Promise<ChecklistRunDto[]> {
    return this.runsService.today(organizationId);
  }

  @Put('today/:templateId/items/:itemId')
  @OrganizationMember('organizationSlug')
  @ApiOkResponse({ type: ChecklistRunDto })
  @ApiOperation({
    summary: '填寫今天檢查表的一個項目；第一次填寫時以範本現況建立當日紀錄',
  })
  fill(
    @OrganizationId() organizationId: string,
    @Param('templateId') templateId: string,
    @Param('itemId') itemId: string,
    @Body() dto: FillChecklistItemDto,
    @Session() { user }: UserSession,
  ): Promise<ChecklistRunDto> {
    return this.runsService.fill(organizationId, templateId, itemId, dto, user);
  }

  @Get('runs')
  @OrganizationMember('organizationSlug')
  @ApiOkResponse({ type: ChecklistRunListResponseDto })
  @ApiOperation({ summary: '檢查表歷史紀錄，依營業日新到舊' })
  findRuns(
    @OrganizationId() organizationId: string,
    @Query() query: ChecklistRunQueryDto,
  ): Promise<ChecklistRunListResponseDto> {
    return this.runsService.findRuns(organizationId, query);
  }

  @Get('runs/export.csv')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '匯出檢查表歷史紀錄 CSV，一個檢查項目一列' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportRuns(
    @OrganizationId() organizationId: string,
    @Query() query: ChecklistRunExportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.runCsvService.runs(organizationId, query);

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="checklist-runs.csv"',
    });
  }
}
