import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import {
  Audit,
  type AuditTarget,
} from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';
import { ReorderDto } from '../menus/dto/reorder.dto.js';

import { ChecklistTemplatesService } from './checklist-templates.service.js';
import {
  ChecklistTemplateDto,
  CreateChecklistTemplateDto,
  UpdateChecklistTemplateDto,
  UpdateStoreChecklistTemplateDto,
} from './dto/checklist-template.dto.js';

export const itemsAudit = (idSource: AuditTarget['idSource']): AuditTarget => ({
  resource: 'checklistTemplate',
  idSource,
  via: { table: 'checklistTemplateItem', ownerColumn: 'templateId' },
});

@ApiTags('checklists')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/checklists/templates')
export class ChecklistTemplatesController {
  constructor(private readonly templatesService: ChecklistTemplatesService) {}

  @Get()
  @OrganizationMember('organizationSlug')
  @ApiOkResponse({ isArray: true, type: ChecklistTemplateDto })
  @ApiOperation({
    summary: '列出門市的例行檢查表範本與項目：先品牌共用的，再門市自己的',
  })
  findAll(
    @OrganizationId() organizationId: string,
  ): Promise<ChecklistTemplateDto[]> {
    return this.templatesService.findForStore(organizationId);
  }

  @Post()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(
    { resource: 'checklistTemplate', idSource: { response: true } },
    itemsAudit({ column: 'templateId', response: true }),
  )
  @ApiCreatedResponse({ type: ChecklistTemplateDto })
  @ApiOperation({ summary: '新增例行檢查表範本' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    return this.templatesService.create(organizationId, dto);
  }

  @Patch('reorder')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('checklistTemplate', { body: 'ids' })
  @ApiOperation({ summary: '重新排序例行檢查表範本' })
  reorder(
    @OrganizationId() organizationId: string,
    @Body() { ids }: ReorderDto,
  ): Promise<void> {
    return this.templatesService.reorder(organizationId, ids);
  }

  @Patch(':templateId')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(
    { resource: 'checklistTemplate', idSource: { param: 'templateId' } },
    itemsAudit({ column: 'templateId', param: 'templateId' }),
  )
  @ApiOkResponse({ type: ChecklistTemplateDto })
  @ApiOperation({ summary: '更新例行檢查表範本；帶 items 時項目以這份為準' })
  update(
    @OrganizationId() organizationId: string,
    @Param('templateId') templateId: string,
    @Body() dto: UpdateChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    return this.templatesService.update(organizationId, templateId, dto);
  }

  @Put(':templateId/store-setting')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(
    {
      resource: 'checklistTemplate',
      idSource: { column: 'templateId', param: 'templateId' },
      via: { table: 'checklistStoreSetting', ownerColumn: 'templateId' },
    },
    itemsAudit({ column: 'templateId', param: 'templateId' }),
  )
  @ApiOkResponse({ type: ChecklistTemplateDto })
  @ApiOperation({
    summary:
      '調整品牌共用範本在這間門市的用法：是否使用、不適用的項目與另加的項目',
  })
  updateForStore(
    @OrganizationId() organizationId: string,
    @Param('templateId') templateId: string,
    @Body() dto: UpdateStoreChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    return this.templatesService.updateForStore(
      organizationId,
      templateId,
      dto,
    );
  }

  @Delete(':templateId')
  @HttpCode(204)
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('checklistTemplate', { param: 'templateId' })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除例行檢查表範本（既有的執行紀錄保留快照）' })
  remove(
    @OrganizationId() organizationId: string,
    @Param('templateId') templateId: string,
  ): Promise<void> {
    return this.templatesService.remove(organizationId, templateId);
  }
}
