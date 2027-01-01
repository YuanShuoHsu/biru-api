import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { IdsDto } from '../common/dto/ids.dto.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { actor } from './attendance-actor.js';
import { AttendanceAutoScheduleService } from './attendance-auto-schedule.service.js';
import { AttendanceShiftDraftsService } from './attendance-shift-drafts.service.js';
import { AttendanceIdResponseDto } from './dto/attendance-id-response.dto.js';
import {
  AttendanceShiftDraftResponseDto,
  CreateAttendanceShiftDraftsDto,
  GenerateAttendanceShiftDraftsDto,
  GenerateAttendanceShiftDraftsResponseDto,
  PublishAttendanceShiftDraftsDto,
  UpdateAttendanceShiftDraftDto,
} from './dto/attendance-shift-draft.dto.js';
import { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import { AttendanceShiftRecordResponseDto } from './dto/attendance-shift-response.dto.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance/shift-drafts')
export class AttendanceShiftDraftsController {
  constructor(
    private readonly attendanceShiftDraftsService: AttendanceShiftDraftsService,
    private readonly attendanceAutoScheduleService: AttendanceAutoScheduleService,
  ) {}

  @Get()
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '指定期間尚未發布的班表草稿' })
  drafts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftRangeQueryDto,
  ): Promise<AttendanceShiftDraftResponseDto[]> {
    return this.attendanceShiftDraftsService.drafts(actor(req, session), query);
  }

  @Post()
  @Roles({ shift: ['create'] }, 'organizationSlug')
  @ApiOperation({
    summary: '批次建立班表草稿',
    description: '員工看不到草稿；工時、假別等排班規則在發布時才檢查',
  })
  createDrafts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { shifts }: CreateAttendanceShiftDraftsDto,
  ): Promise<AttendanceIdResponseDto[]> {
    return this.attendanceShiftDraftsService.createDrafts(
      actor(req, session),
      shifts,
    );
  }

  @Post('generate')
  @Roles({ shift: ['create'] }, 'organizationSlug')
  @ApiOperation({
    summary: '自動排出一週的班表草稿',
    description:
      '依人力需求預測補足已排班次與草稿不夠的時段，只排員工填了可上班時段的工作日，每日 8 小時、每週 40 小時以內；補不滿的時段建立沒有員工的草稿。重排會先移除該週舊的缺人草稿，已有員工的草稿不動。dryRun 只回傳結果。',
  })
  generateDrafts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: GenerateAttendanceShiftDraftsDto,
  ): Promise<GenerateAttendanceShiftDraftsResponseDto> {
    return this.attendanceAutoScheduleService.generate(
      actor(req, session),
      dto,
    );
  }

  @Post('publish')
  @Roles({ shift: ['create'] }, 'organizationSlug')
  @ApiOperation({
    summary: '發布班表草稿',
    description:
      '依排班規則檢查後建立正式班次、移除草稿並通知有班的員工；任一筆不通過則整批不發布。缺人的草稿改開成空班，已經開始的時段只移除草稿。dryRun 只檢查。',
  })
  publishDrafts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: PublishAttendanceShiftDraftsDto,
  ): Promise<AttendanceShiftRecordResponseDto[]> {
    return this.attendanceShiftDraftsService.publishDrafts(
      actor(req, session),
      dto,
    );
  }

  @Patch(':id')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '修改班表草稿' })
  updateDraft(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: UpdateAttendanceShiftDraftDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceShiftDraftsService.updateDraft(
      actor(req, session),
      id,
      dto,
    );
  }

  @Delete()
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '批次刪除班表草稿' })
  deleteDrafts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.attendanceShiftDraftsService.deleteDrafts(
      actor(req, session),
      ids,
    );
  }
}
