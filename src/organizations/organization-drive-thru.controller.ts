import { Body, Controller, Patch } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { UpdateOrganizationDriveThruDto } from './dto/organization-drive-thru.dto.js';
import { OrganizationResponseDto } from './dto/organization-response.dto.js';
import { OrganizationsService } from './organizations.service.js';

@ApiTags('organizations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/drive-thru')
export class OrganizationDriveThruController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Patch()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('organization', { column: 'id', organization: true })
  @ApiOperation({ summary: '設定門市有沒有貓速通' })
  @ApiOkResponse({ type: OrganizationResponseDto })
  update(
    @OrganizationId() organizationId: string,
    @Body() body: UpdateOrganizationDriveThruDto,
  ): Promise<OrganizationResponseDto> {
    return this.organizationsService.setDriveThru(organizationId, body);
  }
}
