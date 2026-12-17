import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { CreateTabletDto, TabletResponseDto } from './dto/tablet.dto.js';
import { TabletsService } from './tablets.service.js';

@ApiTags('tablets')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/tablets')
export class TabletsController {
  constructor(private readonly tabletsService: TabletsService) {}

  @Post()
  @Roles({ tablet: ['create'] }, 'organizationSlug')
  @Audit('tablet', { response: true })
  @ApiCreatedResponse({ type: TabletResponseDto })
  @ApiOperation({ summary: '以平板上的綁定代碼核准平板' })
  create(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Body() dto: CreateTabletDto,
  ): Promise<TabletResponseDto> {
    return this.tabletsService.approve(organizationId, session.user.id, dto);
  }

  @Get()
  @Roles({ tablet: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: TabletResponseDto, isArray: true })
  @ApiOperation({ summary: '列出門市已核准、未撤銷的平板' })
  findAll(
    @OrganizationId() organizationId: string,
  ): Promise<TabletResponseDto[]> {
    return this.tabletsService.findAll(organizationId);
  }

  @Delete(':tabletId')
  @HttpCode(204)
  @Roles({ tablet: ['delete'] }, 'organizationSlug')
  @Audit({
    resource: 'tablet',
    idSource: { param: 'tabletId' },
    action: 'update',
  })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '撤銷平板：裝置憑證立即失效，保留紀錄' })
  revoke(
    @OrganizationId() organizationId: string,
    @Param('tabletId') tabletId: string,
  ): Promise<void> {
    return this.tabletsService.revoke(organizationId, tabletId);
  }
}
