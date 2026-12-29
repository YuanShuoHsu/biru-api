import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { ReorderDto } from '../menus/dto/reorder.dto.js';

import { itemsAudit } from './checklist-templates.controller.js';
import { ChecklistTemplatesService } from './checklist-templates.service.js';
import {
  ChecklistTemplateDto,
  CreateChecklistTemplateDto,
  UpdateChecklistTemplateDto,
} from './dto/checklist-template.dto.js';

@ApiTags('checklists')
@UseGuards(AdminGuard)
@Controller('checklist-templates')
export class AdminChecklistTemplatesController {
  constructor(private readonly templatesService: ChecklistTemplatesService) {}

  @Get()
  @ApiOkResponse({ isArray: true, type: ChecklistTemplateDto })
  @ApiOperation({ summary: '列出品牌共用的例行檢查表範本與項目' })
  findAll(): Promise<ChecklistTemplateDto[]> {
    return this.templatesService.findBrand();
  }

  @Post()
  @Audit(
    { resource: 'checklistTemplate', idSource: { response: true } },
    itemsAudit({ column: 'templateId', response: true }),
  )
  @ApiCreatedResponse({ type: ChecklistTemplateDto })
  @ApiOperation({ summary: '新增品牌共用範本，所有門市立即使用' })
  create(
    @Body() dto: CreateChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    return this.templatesService.create(null, dto);
  }

  @Patch('reorder')
  @Audit('checklistTemplate', { body: 'ids' })
  @ApiOperation({ summary: '重新排序品牌共用範本' })
  reorder(@Body() { ids }: ReorderDto): Promise<void> {
    return this.templatesService.reorder(null, ids);
  }

  @Patch(':templateId')
  @Audit(
    { resource: 'checklistTemplate', idSource: { param: 'templateId' } },
    itemsAudit({ column: 'templateId', param: 'templateId' }),
  )
  @ApiOkResponse({ type: ChecklistTemplateDto })
  @ApiOperation({
    summary:
      '更新品牌共用範本；帶 items 時品牌項目以這份為準，門市加的項目不變',
  })
  update(
    @Param('templateId') templateId: string,
    @Body() dto: UpdateChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    return this.templatesService.update(null, templateId, dto);
  }

  @Delete(':templateId')
  @HttpCode(204)
  @Audit('checklistTemplate', { param: 'templateId' })
  @ApiNoContentResponse()
  @ApiOperation({
    summary:
      '刪除品牌共用範本，連同各門市在上面加的項目（既有的執行紀錄保留快照）',
  })
  remove(@Param('templateId') templateId: string): Promise<void> {
    return this.templatesService.remove(null, templateId);
  }
}
