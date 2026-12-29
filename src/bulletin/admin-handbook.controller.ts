import { Body, Controller, Get, Post, Put, UseGuards } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  HandbookDraftDto,
  HandbookVersionDto,
  PublishHandbookDto,
  UpdateHandbookDraftDto,
} from './dto/handbook.dto.js';
import { HandbookService } from './handbook.service.js';

@ApiTags('bulletin')
@UseGuards(AdminGuard)
@Controller('handbook')
export class AdminHandbookController {
  constructor(private readonly handbookService: HandbookService) {}

  @Get('draft')
  @ApiOkResponse({ type: HandbookDraftDto })
  @ApiOperation({ summary: '全品牌員工守則的草稿；還沒存過時為預設守則' })
  findDraft(): Promise<HandbookDraftDto> {
    return this.handbookService.findDraft();
  }

  @Put('draft')
  @ApiOkResponse({ type: HandbookDraftDto })
  @ApiOperation({ summary: '儲存草稿，員工要到發布後才看得到' })
  saveDraft(
    @Body() dto: UpdateHandbookDraftDto,
    @Session() { user }: UserSession,
  ): Promise<HandbookDraftDto> {
    return this.handbookService.saveDraft(dto, user);
  }

  @Get('versions')
  @ApiOkResponse({ isArray: true, type: HandbookVersionDto })
  @ApiOperation({ summary: '發布過的版本，新到舊' })
  findVersions(): Promise<HandbookVersionDto[]> {
    return this.handbookService.findVersions();
  }

  @Post('versions')
  @ApiCreatedResponse({ type: HandbookDraftDto })
  @ApiOperation({ summary: '把草稿發布成新版本' })
  publish(
    @Body() dto: PublishHandbookDto,
    @Session() { user }: UserSession,
  ): Promise<HandbookDraftDto> {
    return this.handbookService.publish(dto, user);
  }
}
