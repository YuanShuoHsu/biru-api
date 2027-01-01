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

import { UpdateOrganizationOpeningDto } from './dto/organization-opening.dto.js';
import { OrganizationResponseDto } from './dto/organization-response.dto.js';
import { OrganizationsService } from './organizations.service.js';

@ApiTags('organizations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/opening')
export class OrganizationOpeningController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Patch()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('organization', { column: 'id', organization: true })
  @ApiOperation({
    summary: '設定門市尚未開幕與開幕日；開幕日前還有自取訂單或訂位時回 409',
  })
  @ApiOkResponse({ type: OrganizationResponseDto })
  update(
    @OrganizationId() organizationId: string,
    @Body() body: UpdateOrganizationOpeningDto,
  ): Promise<OrganizationResponseDto> {
    return this.organizationsService.setOpening(organizationId, body);
  }
}
