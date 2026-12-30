import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { actor } from '../attendance/attendance-actor.js';
import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import {
  CopyStoreSetupDto,
  CopyStoreSetupResponseDto,
} from './dto/copy-store-setup.dto.js';
import { StoreSetupService } from './store-setup.service.js';

@ApiTags('organizations')
@ApiParam({ name: 'organizationSlug', type: String })
@UseGuards(AdminGuard)
@Controller('organizations/:organizationSlug/setup-copies')
export class StoreSetupController {
  constructor(private readonly storeSetupService: StoreSetupService) {}

  @Post()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('kitchenStation', { column: 'organizationId', organization: true })
  @ApiCreatedResponse({ type: CopyStoreSetupResponseDto })
  @ApiOperation({
    summary: '從另一間門市複製工作站與班別；已有同名的就略過，之後各店自己改',
  })
  copy(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { sourceOrganizationId }: CopyStoreSetupDto,
  ): Promise<CopyStoreSetupResponseDto> {
    return this.storeSetupService.copyFrom(
      actor(req, session),
      sourceOrganizationId,
    );
  }
}
