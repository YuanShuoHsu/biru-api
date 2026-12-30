import { Body, Controller, Get, Post, Put, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { actor } from './attendance-actor.js';
import { AttendanceAvailabilityService } from './attendance-availability.service.js';
import {
  AttendanceAvailabilityQueryDto,
  AttendanceAvailabilityResponseDto,
  AttendanceEmployeeAvailabilityResponseDto,
  RemindAttendanceAvailabilityDto,
  SaveAttendanceAvailabilityDto,
} from './dto/attendance-availability.dto.js';
import { AttendanceIdResponseDto } from './dto/attendance-id-response.dto.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance')
export class AttendanceAvailabilityController {
  constructor(
    private readonly attendanceAvailabilityService: AttendanceAvailabilityService,
  ) {}

  @Get('me/availability')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我的可上班時段' })
  myAvailability(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
  ): Promise<AttendanceAvailabilityResponseDto> {
    return this.attendanceAvailabilityService.myAvailability(
      actor(req, session),
    );
  }

  @Put('me/availability')
  @OrganizationMember('organizationSlug')
  @ApiOperation({
    summary: '設定我的可上班時段',
    description: '整組取代每週時段與今天起的單日例外',
  })
  saveMyAvailability(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: SaveAttendanceAvailabilityDto,
  ): Promise<AttendanceAvailabilityResponseDto> {
    return this.attendanceAvailabilityService.saveMyAvailability(
      actor(req, session),
      dto,
    );
  }

  @Get('availability')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '員工的可上班時段',
    description: '未指定員工時列出未離職的員工',
  })
  availability(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceAvailabilityQueryDto,
  ): Promise<AttendanceEmployeeAvailabilityResponseDto[]> {
    return this.attendanceAvailabilityService.availability(
      actor(req, session),
      query,
    );
  }

  @Post('availability/remind')
  @Roles({ shift: ['create'] }, 'organizationSlug')
  @ApiOperation({
    summary: '提醒員工填可上班時段',
    description:
      '只通知在職、還沒填任何每週時段與今天起單日例外的員工，不含自己；回傳實際通知的員工',
  })
  remindAvailability(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { employeeIds }: RemindAttendanceAvailabilityDto,
  ): Promise<AttendanceIdResponseDto[]> {
    return this.attendanceAvailabilityService.remind(
      actor(req, session),
      employeeIds,
    );
  }
}
