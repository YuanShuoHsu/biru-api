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

import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { HasPermission } from '../menus/decorators/permission.decorator.js';
import { OrganizationMember } from '../menus/decorators/roles.decorator.js';

import {
  CreateHandoverNoteDto,
  HandoverNoteDto,
  HandoverNoteListResponseDto,
  HandoverNoteQueryDto,
  UpdateHandoverNoteDto,
} from './dto/handover-note.dto.js';
import { HandoverNotesService } from './handover-notes.service.js';

@ApiTags('bulletin')
@ApiParam({ name: 'organizationSlug', type: String })
@OrganizationMember('organizationSlug')
@Controller('organizations/:organizationSlug/handover-notes')
export class HandoverNotesController {
  constructor(private readonly handoverNotesService: HandoverNotesService) {}

  @Get()
  @ApiOkResponse({ type: HandoverNoteListResponseDto })
  @ApiOperation({ summary: '本店的交接事項，新到舊' })
  findAll(
    @OrganizationId() organizationId: string,
    @Query() query: HandoverNoteQueryDto,
    @Session() { user }: UserSession,
    @HasPermission({ handoverNote: ['delete'] }) canDeleteAny: boolean,
  ): Promise<HandoverNoteListResponseDto> {
    return this.handoverNotesService.findAll(organizationId, query, {
      userId: user.id,
      canDeleteAny,
    });
  }

  @Post()
  @ApiCreatedResponse({ type: HandoverNoteDto })
  @ApiOperation({ summary: '寫一則交接事項' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateHandoverNoteDto,
    @Session() { user }: UserSession,
  ): Promise<HandoverNoteDto> {
    return this.handoverNotesService.create(organizationId, dto, user);
  }

  @Patch(':handoverNoteId')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: '標記已處理，或改回未處理' })
  update(
    @OrganizationId() organizationId: string,
    @Param('handoverNoteId') handoverNoteId: string,
    @Body() { resolved }: UpdateHandoverNoteDto,
    @Session() { user }: UserSession,
  ): Promise<void> {
    return this.handoverNotesService.setResolved(
      organizationId,
      handoverNoteId,
      resolved,
      user,
    );
  }

  @Delete(':handoverNoteId')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '刪除自己寫的交接事項；管理員與擁有者可刪除別人寫的',
  })
  remove(
    @OrganizationId() organizationId: string,
    @Param('handoverNoteId') handoverNoteId: string,
    @Session() { user }: UserSession,
    @HasPermission({ handoverNote: ['delete'] }) canDeleteAny: boolean,
  ): Promise<void> {
    return this.handoverNotesService.remove(organizationId, handoverNoteId, {
      userId: user.id,
      canDeleteAny,
    });
  }
}
