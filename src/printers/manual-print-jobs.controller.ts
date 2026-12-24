import { Body, Controller, Post } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  CreateManualPrintJobDto,
  ManualPrintJobResponseDto,
} from './dto/manual-print-job.dto.js';
import { ManualPrintService } from './manual-print.service.js';

@ApiTags('organizations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/manual-print-jobs')
export class ManualPrintJobsController {
  constructor(private readonly manualPrintService: ManualPrintService) {}

  @Post()
  @Roles({ inventory: ['read'] }, 'organizationSlug')
  @Audit({
    resource: 'organization',
    idSource: { response: true },
    via: { table: 'manualPrintJob', ownerColumn: 'organizationId' },
  })
  @ApiCreatedResponse({ type: ManualPrintJobResponseDto })
  @ApiOperation({ summary: '列印便條（純文字，送到發票印表機）' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateManualPrintJobDto,
    @Session() session: UserSession,
  ): Promise<ManualPrintJobResponseDto> {
    return this.manualPrintService.enqueue(
      organizationId,
      dto,
      session.user.id,
    );
  }
}
