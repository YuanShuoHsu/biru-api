import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  ForbiddenException,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import type { Auth } from '../auth/index.js';
import { IdsDto } from '../common/dto/ids.dto.js';
import { clientIp } from '../common/trusted-proxy.js';
import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { actor } from './attendance-actor.js';
import { AttendanceShiftCsvService } from './attendance-shift-csv.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';
import { AttendanceStaffingService } from './attendance-staffing.service.js';
import { AttendanceHolidaySubstituteCandidatesQueryDto } from './dto/attendance-holiday-substitute.dto.js';
import { AttendanceIdResponseDto } from './dto/attendance-id-response.dto.js';
import {
  AttendanceShiftExportQueryDto,
  AttendanceShiftPaginationQueryDto,
} from './dto/attendance-shift-pagination-query.dto.js';
import { AttendanceOtherStoreShiftResponseDto } from './dto/attendance-other-store-shift.dto.js';
import { AttendanceShiftRangeQueryDto } from './dto/attendance-shift-range-query.dto.js';
import {
  AttendanceCalendarDayKindsResponseDto,
  AttendanceHolidaySubstituteCandidatesResponseDto,
  AttendancePunchResponseDto,
  AttendanceShiftRecordResponseDto,
  AttendanceShiftResponseDto,
  AttendanceShiftsResponseDto,
  AttendanceTeamResponseDto,
} from './dto/attendance-shift-response.dto.js';
import {
  AttendanceStaffingForecastQueryDto,
  AttendanceStaffingForecastResponseDto,
} from './dto/attendance-staffing-forecast.dto.js';
import {
  AttendanceCopyWeekResponseDto,
  CopyAttendanceWeekDto,
} from './dto/copy-attendance-week.dto.js';
import { CreateAttendancePunchDto } from './dto/create-attendance-punch.dto.js';
import {
  CancelAttendanceShiftDto,
  CreateAttendanceShiftsDto,
  UpdateAttendanceShiftDto,
} from './dto/create-attendance-shifts.dto.js';
import { AttendanceBatchResponseDto } from './dto/review-attendance-request.dto.js';
import { SetMealSignatureDto } from './dto/set-meal-signature.dto.js';
import { StaffBenefitsResponseDto } from './dto/staff-benefits-response.dto.js';
import { StaffBenefitsService } from './staff-benefits.service.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance')
export class AttendanceShiftsController {
  constructor(
    private readonly attendanceShiftCsvService: AttendanceShiftCsvService,
    private readonly attendanceShiftsService: AttendanceShiftsService,
    private readonly attendanceStaffingService: AttendanceStaffingService,
    private readonly staffBenefitsService: StaffBenefitsService,
  ) {}

  @Get('me/shifts')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我的班表' })
  myShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftPaginationQueryDto,
  ): Promise<AttendanceShiftsResponseDto> {
    return this.attendanceShiftsService.shifts(
      actor(req, session),
      query,
      true,
    );
  }

  @Get('me/shifts/punchable')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我目前可打卡的班次' })
  myPunchableShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
  ): Promise<AttendanceShiftResponseDto[]> {
    return this.attendanceShiftsService.punchableShifts(actor(req, session));
  }

  @Get('me/staff-benefits')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我今天的員工餐、飲料與折扣' })
  myStaffBenefits(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
  ): Promise<StaffBenefitsResponseDto> {
    return this.staffBenefitsService.today(actor(req, session));
  }

  @Put('me/meal-signature')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '同意或撤回以電子方式簽署就食名單' })
  setMyMealSignature(
    @Req() req: AuthRequest,
    @Session() session: UserSession<Auth>,
    @Body() dto: SetMealSignatureDto,
  ): Promise<StaffBenefitsResponseDto> {
    // 平台管理員模擬登入時不能代替本人同意
    if (session.session.impersonatedBy) throw new ForbiddenException();

    return this.staffBenefitsService.setMealSignature(
      actor(req, session),
      dto.agreed,
    );
  }

  @Get('shifts')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '全店班表' })
  shifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftPaginationQueryDto,
  ): Promise<AttendanceShiftsResponseDto> {
    if (query.unreviewedOvertime)
      return this.attendanceShiftsService.unreviewedOvertimeShifts(
        actor(req, session),
        query,
      );
    if (query.incompleteAttendance)
      return this.attendanceShiftsService.incompleteAttendanceShifts(
        actor(req, session),
        query,
      );
    return this.attendanceShiftsService.shifts(
      actor(req, session),
      query,
      false,
    );
  }

  @Get('shifts/export.csv')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出全店班表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftExportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.attendanceShiftCsvService.shifts(
      actor(req, session),
      query,
    );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="attendance-shifts.csv"',
    });
  }

  @Get('shifts/calendar')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '指定期間的全店班表' })
  calendarShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftRangeQueryDto,
  ): Promise<AttendanceShiftResponseDto[]> {
    return this.attendanceShiftsService.calendarShifts(
      actor(req, session),
      query,
    );
  }

  @Get('shifts/other-stores')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '本店員工在同一雇主其他門市的班次' })
  otherStoreShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftRangeQueryDto,
  ): Promise<AttendanceOtherStoreShiftResponseDto[]> {
    return this.attendanceShiftsService.otherStoreShifts(
      actor(req, session),
      query,
    );
  }

  @Get('holiday-substitutes/candidate-shifts')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '可指定為補假日的工作日班次' })
  holidaySubstituteCandidates(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceHolidaySubstituteCandidatesQueryDto,
  ): Promise<AttendanceHolidaySubstituteCandidatesResponseDto> {
    return this.attendanceShiftsService.holidaySubstituteCandidates(
      actor(req, session),
      query,
    );
  }

  @Get('day-kinds/calendar')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '指定期間各員工的假日、例假與休息日' })
  calendarDayKinds(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceShiftRangeQueryDto,
  ): Promise<AttendanceCalendarDayKindsResponseDto> {
    return this.attendanceShiftsService.calendarDayKinds(
      actor(req, session),
      query,
    );
  }

  @Get('teams')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '可排班的團隊與其成員' })
  teams(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
  ): Promise<AttendanceTeamResponseDto[]> {
    return this.attendanceShiftsService.teams(actor(req, session));
  }

  @Get('staffing-forecast')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '指定週每個營業小時的預測單量與所需人數',
    description:
      '依近 8 週同星期、同小時的出餐單量與在班人數推估；資料不足時依序改用全品牌資料與預設值',
  })
  staffingForecast(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceStaffingForecastQueryDto,
  ): Promise<AttendanceStaffingForecastResponseDto> {
    return this.attendanceStaffingService.forecast(actor(req, session), query);
  }

  @Post('shifts')
  @Roles({ shift: ['create'] }, 'organizationSlug')
  @ApiOperation({ summary: '批次建立班表' })
  createShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CreateAttendanceShiftsDto,
  ): Promise<AttendanceShiftRecordResponseDto[]> {
    return this.attendanceShiftsService.createShifts(
      actor(req, session),
      dto.shifts,
      dto.dryRun,
    );
  }

  @Post('shifts/copy-week')
  @Roles({ shift: ['create'] }, 'organizationSlug')
  @ApiOperation({
    summary: '將指定週的平日班次複製到之後數週',
    description:
      '無法排入的班次（假日、休息日、例假、已有班、請假等）會跳過並附上原因；七休一等整週法規檢查不通過則整批不建立。dryRun 只回傳預計結果。',
  })
  copyWeek(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CopyAttendanceWeekDto,
  ): Promise<AttendanceCopyWeekResponseDto> {
    return this.attendanceShiftsService.copyWeek(actor(req, session), dto);
  }

  @Patch('shifts/cancel')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '批次取消班別',
    description:
      '逐筆取消，無法取消的班次（已有打卡或申請、已開始、薪資單已發布等）會跳過並附上原因。',
  })
  cancelShifts(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { ids }: IdsDto,
  ): Promise<AttendanceBatchResponseDto> {
    return this.attendanceShiftsService.cancelShifts(actor(req, session), ids);
  }

  @Patch('shifts/:id')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '修改班別時段或改排其他員工' })
  updateShift(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: UpdateAttendanceShiftDto,
  ): Promise<AttendanceShiftRecordResponseDto> {
    return this.attendanceShiftsService.updateShift(
      actor(req, session),
      id,
      dto,
    );
  }

  @Patch('shifts/:id/cancel')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '取消班別' })
  cancelShift(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: CancelAttendanceShiftDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceShiftsService.cancelShift(
      actor(req, session),
      id,
      dto,
    );
  }

  @Patch('shifts/:id/restore')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '復原已取消的班別',
    description: '依目前資料重新檢查排班規則，不通過則不復原',
  })
  restoreShift(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceShiftsService.restoreShift(actor(req, session), id);
  }

  @Post('punch')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '打卡（上下班）' })
  punch(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CreateAttendancePunchDto,
  ): Promise<AttendancePunchResponseDto> {
    return this.attendanceShiftsService.punch(
      actor(req, session),
      dto,
      clientIp(req) ?? '',
    );
  }
}
