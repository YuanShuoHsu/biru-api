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
import { AttendanceRequestsService } from './attendance-requests.service.js';
import { AttendanceIdResponseDto } from './dto/attendance-id-response.dto.js';
import {
  AttendanceLeaveEstimateQueryDto,
  AttendanceLeaveEstimateResponseDto,
} from './dto/attendance-leave-estimate.dto.js';
import { AttendanceRequestPaginationQueryDto } from './dto/attendance-request-pagination-query.dto.js';
import {
  AttendanceRequestRecordResponseDto,
  AttendanceRequestResponseDto,
  AttendanceRequestsResponseDto,
  AttendanceReviewCountsResponseDto,
} from './dto/attendance-request-response.dto.js';
import { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import { CreateAttendanceRequestDto } from './dto/create-attendance-request.dto.js';
import {
  RequestOvertimeRevocationDto,
  ReviewOvertimeRevocationDto,
} from './dto/overtime-revocation.dto.js';
import { ReviewAttendanceExtraWorkDto } from './dto/review-attendance-extra-work.dto.js';
import {
  AttendanceBatchResponseDto,
  ReviewAttendanceBatchDto,
  ReviewAttendanceRequestDto,
} from './dto/review-attendance-request.dto.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance')
export class AttendanceRequestsController {
  constructor(
    private readonly attendanceRequestsService: AttendanceRequestsService,
  ) {}

  @Get('me/requests')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我的申請單' })
  myRequests(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceRequestPaginationQueryDto,
  ): Promise<AttendanceRequestsResponseDto> {
    return this.attendanceRequestsService.requests(
      actor(req, session),
      query,
      true,
    );
  }

  @Get('review-counts')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '目前使用者可審核的待審件數' })
  reviewCounts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
  ): Promise<AttendanceReviewCountsResponseDto> {
    return this.attendanceRequestsService.reviewCounts(actor(req, session));
  }

  @Get('requests')
  @Roles({ attendanceRequest: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '全店申請單' })
  requests(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceRequestPaginationQueryDto,
  ): Promise<AttendanceRequestsResponseDto> {
    return this.attendanceRequestsService.requests(
      actor(req, session),
      query,
      false,
    );
  }

  @Get('leaves/calendar')
  @Roles({ attendanceRequest: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '指定期間已核准的全店請假（含撤假待審）' })
  calendarLeaves(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftRangeQueryDto,
  ): Promise<AttendanceRequestResponseDto[]> {
    return this.attendanceRequestsService.calendarLeaves(
      actor(req, session),
      query,
    );
  }

  @Get('leaves/estimate')
  @OrganizationMember('organizationSlug')
  @ApiOperation({
    summary: '試算本人請假會扣的時數',
    description:
      '依送出請假時的同一套檢查計算，不建立申請；無法申請時回傳與送出時相同的錯誤。',
  })
  estimateLeave(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveEstimateQueryDto,
  ): Promise<AttendanceLeaveEstimateResponseDto> {
    return this.attendanceRequestsService.estimateLeave(
      actor(req, session),
      query,
    );
  }

  @Post('requests')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '送出補打卡、請假或加班申請' })
  createRequest(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CreateAttendanceRequestDto,
  ): Promise<AttendanceRequestRecordResponseDto> {
    return this.attendanceRequestsService.createRequest(
      actor(req, session),
      dto,
    );
  }

  @Patch('requests/review')
  @Roles({ attendanceRequest: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '批次審核申請單',
    description:
      '逐筆審核，無法審核的申請（需查驗證明、例假出勤、尚未核給額度等）會跳過並附上原因。',
  })
  reviewBatch(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: ReviewAttendanceBatchDto,
  ): Promise<AttendanceBatchResponseDto> {
    return this.attendanceRequestsService.reviewBatch(actor(req, session), dto);
  }

  @Patch('requests/:id/review')
  @Roles({ attendanceRequest: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '審核申請單' })
  review(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: ReviewAttendanceRequestDto,
  ): Promise<AttendanceRequestRecordResponseDto> {
    return this.attendanceRequestsService.review(actor(req, session), id, dto);
  }

  @Post('shifts/extra-work-reviews')
  @Roles({ attendanceRequest: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '批次審核排班外的打卡時數',
    description: 'ids 為班次 id，每個班次所有尚未審核的時段一併審核。',
  })
  reviewExtraWorkBatch(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: ReviewAttendanceBatchDto,
  ): Promise<AttendanceBatchResponseDto> {
    return this.attendanceRequestsService.reviewExtraWorkBatch(
      actor(req, session),
      dto,
    );
  }

  @Post('shifts/:id/extra-work-reviews')
  @Roles({ attendanceRequest: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '審核排班外的打卡時數' })
  reviewExtraWork(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: ReviewAttendanceExtraWorkDto,
  ): Promise<AttendanceRequestRecordResponseDto> {
    return this.attendanceRequestsService.reviewExtraWork(
      actor(req, session),
      id,
      dto,
    );
  }

  @Patch('requests/:id/withdraw')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '撤回待審的申請；已核准的請假或加班改為申請取消' })
  withdraw(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceRequestsService.withdraw(actor(req, session), id);
  }

  @Post('requests/:id/revocation')
  @Roles({ attendanceRequest: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '主管提出撤銷還沒開始的已核准加班',
    description: '員工同意才生效；不同意或沒有回覆時維持原本的加班。',
  })
  requestOvertimeRevocation(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: RequestOvertimeRevocationDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceRequestsService.requestOvertimeRevocation(
      actor(req, session),
      id,
      dto,
    );
  }

  @Patch('requests/:id/revocation')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '員工同意或不同意主管提出的加班撤銷' })
  reviewOvertimeRevocation(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: ReviewOvertimeRevocationDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceRequestsService.reviewOvertimeRevocation(
      actor(req, session),
      id,
      dto,
    );
  }
}
