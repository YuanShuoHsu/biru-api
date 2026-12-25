import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { actor } from './attendance-actor.js';
import { AttendanceShiftChangesService } from './attendance-shift-changes.service.js';
import { AttendanceIdResponseDto } from './dto/attendance-id-response.dto.js';
import { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import {
  ClaimableShiftResponseDto,
  OpenShiftResponseDto,
  ReleaseAttendanceShiftDto,
  ReviewShiftSwapDto,
  SwapAttendanceShiftDto,
  SwapCandidateResponseDto,
  SwapCandidatesQueryDto,
} from './dto/shift-change.dto.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance')
export class AttendanceShiftChangesController {
  constructor(
    private readonly shiftChangesService: AttendanceShiftChangesService,
  ) {}

  @Get('me/swap-candidates')
  @OrganizationMember('organizationSlug')
  @ApiOperation({
    summary: '可以和我這個班交換的同事班次',
    description: '前後 14 天內、還沒開始，且雙方都在對方那個班的團隊裡。',
  })
  swapCandidates(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() { shiftId }: SwapCandidatesQueryDto,
  ): Promise<SwapCandidateResponseDto[]> {
    return this.shiftChangesService.swapCandidates(
      actor(req, session),
      shiftId,
    );
  }

  @Get('me/open-shifts')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我可以認領的空班' })
  claimableShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
  ): Promise<ClaimableShiftResponseDto[]> {
    return this.shiftChangesService.claimableShifts(actor(req, session));
  }

  @Get('open-shifts')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '指定期間開放認領的空班' })
  openShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftRangeQueryDto,
  ): Promise<OpenShiftResponseDto[]> {
    return this.shiftChangesService.openShifts(actor(req, session), query);
  }

  @Patch('open-shifts/:id/close')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '不再開放認領這個空班',
    description: '員工讓出的班仍由原本的員工負責；待審的認領一併駁回。',
  })
  closeOpenShift(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.shiftChangesService.close(actor(req, session), id);
  }

  @Post('open-shifts/:id/claims')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '申請認領空班，由主管核准' })
  claimShift(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.shiftChangesService.claim(actor(req, session), id);
  }

  @Post('shift-releases')
  @OrganizationMember('organizationSlug')
  @ApiOperation({
    summary: '申請讓出自己的班',
    description:
      '主管核准後開放同事認領；有人認領並核准前，這個班仍由自己負責。',
  })
  releaseShift(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: ReleaseAttendanceShiftDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.shiftChangesService.release(actor(req, session), dto);
  }

  @Post('shift-swaps')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '申請和同事換班，對方同意後由主管核准' })
  swapShift(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: SwapAttendanceShiftDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.shiftChangesService.swap(actor(req, session), dto);
  }

  @Patch('shift-swaps/:id/counterpart')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '同意或拒絕同事提出的換班' })
  reviewSwap(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: ReviewShiftSwapDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.shiftChangesService.reviewSwap(actor(req, session), id, dto);
  }
}
