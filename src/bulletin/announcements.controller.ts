import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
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
import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';

import { AnnouncementsService } from './announcements.service.js';
import {
  AnnouncementIdDto,
  AnnouncementListResponseDto,
  AnnouncementQueryDto,
  CreateAnnouncementDto,
  MyAnnouncementDto,
  UpdateAnnouncementDto,
} from './dto/announcement.dto.js';
import { MarkReadDto, StaffReadersDto } from './dto/reader.dto.js';

@ApiTags('bulletin')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/announcements')
export class AnnouncementsController {
  constructor(private readonly announcementsService: AnnouncementsService) {}

  @Get('mine')
  @OrganizationMember('organizationSlug')
  @ApiOkResponse({ isArray: true, type: MyAnnouncementDto })
  @ApiOperation({ summary: '本店今天要給自己看的公告與自己的已讀時間' })
  findMine(
    @OrganizationId() organizationId: string,
    @Session() { user }: UserSession,
  ): Promise<MyAnnouncementDto[]> {
    return this.announcementsService.findMine(organizationId, user.id);
  }

  @Get()
  @Roles({ announcement: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: AnnouncementListResponseDto })
  @ApiOperation({
    summary: '本店公告與發給所有門市的公告，附本店的已讀人數',
  })
  findAll(
    @OrganizationId() organizationId: string,
    @Query() query: AnnouncementQueryDto,
  ): Promise<AnnouncementListResponseDto> {
    return this.announcementsService.findAll(organizationId, query);
  }

  @Post()
  @Roles({ announcement: ['create'] }, 'organizationSlug')
  @Audit('announcement', { response: true })
  @ApiCreatedResponse({ type: AnnouncementIdDto })
  @ApiOperation({ summary: '發布本店公告' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateAnnouncementDto,
    @Session() { user }: UserSession,
  ): Promise<AnnouncementIdDto> {
    return this.announcementsService.create(organizationId, dto, user);
  }

  @Get(':announcementId/readers')
  @Roles({ announcement: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: StaffReadersDto })
  @ApiOperation({ summary: '本店員工對公告目前版本的已讀與未讀名單' })
  findReaders(
    @OrganizationId() organizationId: string,
    @Param('announcementId') announcementId: string,
  ): Promise<StaffReadersDto> {
    return this.announcementsService.findReaders(
      organizationId,
      announcementId,
    );
  }

  @Post(':announcementId/read')
  @HttpCode(204)
  @OrganizationMember('organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({ summary: '自己看過這則公告' })
  markRead(
    @OrganizationId() organizationId: string,
    @Param('announcementId') announcementId: string,
    @Body() { version }: MarkReadDto,
    @Session() { user }: UserSession,
  ): Promise<void> {
    return this.announcementsService.markRead(
      organizationId,
      announcementId,
      version,
      user,
    );
  }

  @Patch(':announcementId')
  @Roles({ announcement: ['update'] }, 'organizationSlug')
  @Audit('announcement', { param: 'announcementId' })
  @ApiOkResponse({ type: AnnouncementIdDto })
  @ApiOperation({ summary: '更新本店公告' })
  update(
    @OrganizationId() organizationId: string,
    @Param('announcementId') announcementId: string,
    @Body() dto: UpdateAnnouncementDto,
  ): Promise<AnnouncementIdDto> {
    return this.announcementsService.update(
      organizationId,
      announcementId,
      dto,
    );
  }

  @Delete(':announcementId')
  @HttpCode(204)
  @Roles({ announcement: ['delete'] }, 'organizationSlug')
  @Audit('announcement', { param: 'announcementId' })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除本店公告與它的已讀紀錄' })
  remove(
    @OrganizationId() organizationId: string,
    @Param('announcementId') announcementId: string,
  ): Promise<void> {
    return this.announcementsService.remove(organizationId, announcementId);
  }
}
