import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import { AnnouncementsService } from './announcements.service.js';
import {
  AnnouncementIdDto,
  CreateBrandAnnouncementDto,
  UpdateBrandAnnouncementDto,
} from './dto/announcement.dto.js';

@ApiTags('bulletin')
@UseGuards(AdminGuard)
@Controller('announcements')
export class AdminAnnouncementsController {
  constructor(private readonly announcementsService: AnnouncementsService) {}

  @Post()
  @Audit('announcement', { response: true })
  @ApiCreatedResponse({ type: AnnouncementIdDto })
  @ApiOperation({ summary: '發布給所有門市的公告，包含之後新增的門市' })
  create(
    @Body() dto: CreateBrandAnnouncementDto,
    @Session() { user }: UserSession,
  ): Promise<AnnouncementIdDto> {
    return this.announcementsService.create(null, dto, user);
  }

  @Patch(':announcementId')
  @Audit('announcement', { param: 'announcementId' })
  @ApiOkResponse({ type: AnnouncementIdDto })
  @ApiOperation({ summary: '更新發給所有門市的公告' })
  update(
    @Param('announcementId') announcementId: string,
    @Body() dto: UpdateBrandAnnouncementDto,
  ): Promise<AnnouncementIdDto> {
    return this.announcementsService.update(null, announcementId, dto);
  }

  @Delete(':announcementId')
  @HttpCode(204)
  @Audit('announcement', { param: 'announcementId' })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除發給所有門市的公告與它的已讀紀錄' })
  remove(@Param('announcementId') announcementId: string): Promise<void> {
    return this.announcementsService.remove(null, announcementId);
  }
}
