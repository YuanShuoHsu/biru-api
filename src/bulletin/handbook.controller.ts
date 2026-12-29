import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';

import { HandbookDto } from './dto/handbook.dto.js';
import { MarkReadDto, StaffReadersDto } from './dto/reader.dto.js';
import { HandbookService } from './handbook.service.js';

@ApiTags('bulletin')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/handbook')
export class HandbookController {
  constructor(private readonly handbookService: HandbookService) {}

  @Get()
  @OrganizationMember('organizationSlug')
  @ApiExtraModels(HandbookDto)
  @ApiOkResponse({
    schema: { nullable: true, allOf: [{ $ref: getSchemaPath(HandbookDto) }] },
  })
  @ApiOperation({
    summary: '目前版本的員工守則與自己的確認狀況；還沒發布過時為 null',
  })
  findCurrent(
    @OrganizationId() organizationId: string,
    @Session() { user }: UserSession,
  ): Promise<HandbookDto | null> {
    return this.handbookService.findCurrent(organizationId, user.id);
  }

  @Post('read')
  @HttpCode(204)
  @OrganizationMember('organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({ summary: '自己看完目前版本的員工守則' })
  markRead(
    @OrganizationId() organizationId: string,
    @Body() { version }: MarkReadDto,
    @Session() { user }: UserSession,
  ): Promise<void> {
    return this.handbookService.markRead(organizationId, version, user);
  }

  @Get('readers')
  @Roles({ announcement: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: StaffReadersDto })
  @ApiOperation({ summary: '本店員工對員工守則的確認狀況' })
  findReaders(
    @OrganizationId() organizationId: string,
  ): Promise<StaffReadersDto> {
    return this.handbookService.findReaders(organizationId);
  }
}
