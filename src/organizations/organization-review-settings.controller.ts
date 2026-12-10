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

import { UpdateOrganizationReviewSettingsDto } from './dto/organization-review-settings.dto.js';
import { OrganizationResponseDto } from './dto/organization-response.dto.js';
import { OrganizationsService } from './organizations.service.js';

@ApiTags('organizations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/review-settings')
export class OrganizationReviewSettingsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Patch()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('organization', { column: 'id', organization: true })
  @ApiOperation({ summary: '設定顧客送出訂單回饋後看到的 Google 評論連結' })
  @ApiOkResponse({ type: OrganizationResponseDto })
  update(
    @OrganizationId() organizationId: string,
    @Body() body: UpdateOrganizationReviewSettingsDto,
  ): Promise<OrganizationResponseDto> {
    return this.organizationsService.setReviewSettings(organizationId, body);
  }
}
