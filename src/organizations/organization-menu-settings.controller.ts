import { Body, Controller, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { OrganizationMember } from '../menus/decorators/roles.decorator.js';

import { UpdateOrganizationMenuSettingsDto } from './dto/organization-menu-settings.dto.js';
import { OrganizationResponseDto } from './dto/organization-response.dto.js';
import { OrganizationsService } from './organizations.service.js';

@ApiTags('organizations')
@UseGuards(AdminGuard)
@Controller('organizations/:organizationId/menu-settings')
export class OrganizationMenuSettingsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Patch()
  @OrganizationMember('organizationId')
  @Audit('organization', { param: 'organizationId' })
  @ApiOperation({
    summary: '設定門市可否自建獨家品項與自訂售價（品牌商品目錄）',
  })
  @ApiOkResponse({ type: OrganizationResponseDto })
  update(
    @Param('organizationId') organizationId: string,
    @Body() body: UpdateOrganizationMenuSettingsDto,
  ): Promise<OrganizationResponseDto> {
    return this.organizationsService.setMenuSettings(organizationId, body);
  }
}
