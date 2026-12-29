import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { IdsDto } from '../common/dto/ids.dto.js';
import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { actor } from './attendance-actor.js';
import { AttendanceAnnualLeaveNoticeCsvService } from './attendance-annual-leave-notice-csv.service.js';
import { AttendanceHolidaySubstituteCsvService } from './attendance-holiday-substitute-csv.service.js';
import { AttendanceLeaveBalanceCsvService } from './attendance-leave-balance-csv.service.js';
import { AttendanceLeaveCaseCsvService } from './attendance-leave-case-csv.service.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import {
  AttendanceAnnualLeaveNoticeExportQueryDto,
  AttendanceAnnualLeaveNoticePaginationQueryDto,
} from './dto/attendance-annual-leave-notice-pagination-query.dto.js';
import { AttendanceAnnualLeaveNoticesResponseDto } from './dto/attendance-annual-leave-notice-response.dto.js';
import {
  AttendanceEmployeeLeavePaginationQueryDto,
  AttendanceEmployeeLeavesResponseDto,
} from './dto/attendance-employee-leave.dto.js';
import {
  AttendanceLeaveBalanceExportQueryDto,
  AttendanceLeaveBalancePaginationQueryDto,
} from './dto/attendance-leave-balance-pagination-query.dto.js';
import {
  AttendanceLeaveBalanceRecordResponseDto,
  AttendanceLeaveBalancesResponseDto,
} from './dto/attendance-leave-balance-response.dto.js';
import {
  AttendanceLeaveCaseExportQueryDto,
  AttendanceLeaveCasePaginationQueryDto,
} from './dto/attendance-leave-case-pagination-query.dto.js';
import {
  AttendanceLeaveCaseRecordResponseDto,
  AttendanceLeaveCasesResponseDto,
} from './dto/attendance-leave-case-response.dto.js';
import { AttendanceLeaveTypePaginationQueryDto } from './dto/attendance-leave-type-pagination-query.dto.js';
import {
  AttendanceLeaveTypeResponseDto,
  AttendanceLeaveTypesResponseDto,
} from './dto/attendance-leave-type-response.dto.js';
import { AttendanceIdResponseDto } from './dto/attendance-id-response.dto.js';
import {
  AttendanceHolidaySubstituteExportQueryDto,
  AttendanceHolidaySubstitutePaginationQueryDto,
  AttendanceHolidaySubstitutesResponseDto,
  CreateAttendanceHolidaySubstituteDto,
} from './dto/attendance-holiday-substitute.dto.js';
import { CreateAttendanceAnnualLeaveDeferralDto } from './dto/create-attendance-annual-leave-deferral.dto.js';
import { CreateAttendanceLeaveCaseDto } from './dto/create-attendance-leave-case.dto.js';
import { SaveAttendanceLeaveBalanceDto } from './dto/save-attendance-leave-balance.dto.js';
import {
  SaveAttendanceLeaveTypeDto,
  UpdateAttendanceLeaveTypeDto,
} from './dto/save-attendance-leave-type.dto.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance')
export class AttendanceLeavesController {
  constructor(
    private readonly attendanceAnnualLeaveNoticeCsvService: AttendanceAnnualLeaveNoticeCsvService,
    private readonly attendanceHolidaySubstituteCsvService: AttendanceHolidaySubstituteCsvService,
    private readonly attendanceLeaveBalanceCsvService: AttendanceLeaveBalanceCsvService,
    private readonly attendanceLeaveCaseCsvService: AttendanceLeaveCaseCsvService,
    private readonly attendanceLeavesService: AttendanceLeavesService,
  ) {}

  @Get('leave-cases')
  @Roles({ leaveCase: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '全店請假案件' })
  leaveCases(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveCasePaginationQueryDto,
  ): Promise<AttendanceLeaveCasesResponseDto> {
    return this.attendanceLeavesService.leaveCases(
      actor(req, session),
      query,
      false,
    );
  }

  @Get('leave-cases/export.csv')
  @Roles({ leaveCase: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出全店請假案件 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportLeaveCases(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveCaseExportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.attendanceLeaveCaseCsvService.leaveCases(
      actor(req, session),
      query,
    );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="attendance-leave-cases.csv"',
    });
  }

  @Get('me/leave-cases')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我的請假案件' })
  myLeaveCases(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveCasePaginationQueryDto,
  ): Promise<AttendanceLeaveCasesResponseDto> {
    return this.attendanceLeavesService.leaveCases(
      actor(req, session),
      query,
      true,
    );
  }

  @Post('leave-cases')
  @Roles({ leaveCase: ['create'] }, 'organizationSlug')
  @ApiOperation({ summary: '建立請假案件' })
  createLeaveCase(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CreateAttendanceLeaveCaseDto,
  ): Promise<AttendanceLeaveCaseRecordResponseDto> {
    return this.attendanceLeavesService.createLeaveCase(
      actor(req, session),
      dto,
    );
  }

  @Patch('leave-cases/:id')
  @Roles({ leaveCase: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '修改請假案件' })
  updateLeaveCase(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: CreateAttendanceLeaveCaseDto,
  ): Promise<AttendanceLeaveCaseRecordResponseDto> {
    return this.attendanceLeavesService.updateLeaveCase(
      actor(req, session),
      id,
      dto,
    );
  }

  @Delete('leave-cases')
  @Roles({ leaveCase: ['delete'] }, 'organizationSlug')
  @ApiOperation({ summary: '批次刪除尚未被使用的請假案件' })
  deleteLeaveCases(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.attendanceLeavesService.deleteLeaveCases(
      actor(req, session),
      ids,
    );
  }

  @Delete('leave-cases/:id')
  @Roles({ leaveCase: ['delete'] }, 'organizationSlug')
  @ApiOperation({ summary: '刪除尚未被使用的請假案件' })
  deleteLeaveCase(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceLeavesService.deleteLeaveCase(
      actor(req, session),
      id,
    );
  }

  @Get('leave-types')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '假別清單' })
  leaveTypes(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveTypePaginationQueryDto,
  ): Promise<AttendanceLeaveTypesResponseDto> {
    return this.attendanceLeavesService.leaveTypes(actor(req, session), query);
  }

  @Post('leave-types')
  @Roles({ leaveType: ['create'] }, 'organizationSlug')
  @ApiOperation({ summary: '新增假別' })
  createLeaveType(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: SaveAttendanceLeaveTypeDto,
  ): Promise<AttendanceLeaveTypeResponseDto> {
    return this.attendanceLeavesService.saveLeaveType(actor(req, session), dto);
  }

  @Patch('leave-types/:id')
  @Roles({ leaveType: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '更新假別' })
  updateLeaveType(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: UpdateAttendanceLeaveTypeDto,
  ): Promise<AttendanceLeaveTypeResponseDto> {
    return this.attendanceLeavesService.saveLeaveType(
      actor(req, session),
      dto,
      id,
    );
  }

  @Delete('leave-types')
  @Roles({ leaveType: ['delete'] }, 'organizationSlug')
  @ApiOperation({ summary: '批次刪除尚未被使用的自訂假別' })
  deleteLeaveTypes(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.attendanceLeavesService.deleteLeaveTypes(
      actor(req, session),
      ids,
    );
  }

  @Delete('leave-types/:id')
  @Roles({ leaveType: ['delete'] }, 'organizationSlug')
  @ApiOperation({ summary: '刪除尚未被使用的自訂假別' })
  deleteLeaveType(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceLeavesService.deleteLeaveType(
      actor(req, session),
      id,
    );
  }

  @Get('me/leave-balances')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我的假別餘額' })
  myLeaveBalances(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveBalancePaginationQueryDto,
  ): Promise<AttendanceLeaveBalancesResponseDto> {
    return this.attendanceLeavesService.leaveBalances(
      actor(req, session),
      query,
      true,
    );
  }

  @Get('me/annual-leave-notices')
  @OrganizationMember('organizationSlug')
  @ApiOperation({
    summary: '我的特休年度書面通知（勞基法 §38 V：特休日期與未休日數工資）',
  })
  myAnnualLeaveNotices(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceAnnualLeaveNoticePaginationQueryDto,
  ): Promise<AttendanceAnnualLeaveNoticesResponseDto> {
    return this.attendanceLeavesService.annualLeaveNotices(
      actor(req, session),
      query,
      true,
    );
  }

  @Get('annual-leave-notices')
  @Roles({ leaveBalance: ['read'], payslip: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '全店特休年度書面通知，含未休工資所以同時需要薪資單讀取權限',
  })
  annualLeaveNotices(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceAnnualLeaveNoticePaginationQueryDto,
  ): Promise<AttendanceAnnualLeaveNoticesResponseDto> {
    return this.attendanceLeavesService.annualLeaveNotices(
      actor(req, session),
      query,
      false,
    );
  }

  @Get('annual-leave-notices/export.csv')
  @Roles({ leaveBalance: ['read'], payslip: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出全店特休年度書面通知 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportAnnualLeaveNotices(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceAnnualLeaveNoticeExportQueryDto,
  ): Promise<StreamableFile> {
    const csv =
      await this.attendanceAnnualLeaveNoticeCsvService.annualLeaveNotices(
        actor(req, session),
        query,
      );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="attendance-annual-leave-notices.csv"',
    });
  }

  @Get('employee-leaves')
  @Roles({ leaveBalance: ['read'], leaveCase: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '在職員工的假別總覽，每人一列',
  })
  employeeLeaves(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceEmployeeLeavePaginationQueryDto,
  ): Promise<AttendanceEmployeeLeavesResponseDto> {
    return this.attendanceLeavesService.employeeLeaves(
      actor(req, session),
      query,
    );
  }

  @Get('leave-balances')
  @Roles({ leaveBalance: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '全店假別餘額' })
  leaveBalances(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveBalancePaginationQueryDto,
  ): Promise<AttendanceLeaveBalancesResponseDto> {
    return this.attendanceLeavesService.leaveBalances(
      actor(req, session),
      query,
      false,
    );
  }

  @Get('leave-balances/export.csv')
  @Roles({ leaveBalance: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出全店假別餘額 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportLeaveBalances(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceLeaveBalanceExportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.attendanceLeaveBalanceCsvService.leaveBalances(
      actor(req, session),
      query,
    );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="attendance-leave-balances.csv"',
    });
  }

  @Put('leave-balances')
  @Roles({ leaveBalance: ['create', 'update'] }, 'organizationSlug')
  @ApiOperation({ summary: '設定假別給假時數' })
  saveLeaveBalance(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: SaveAttendanceLeaveBalanceDto,
  ): Promise<AttendanceLeaveBalanceRecordResponseDto> {
    return this.attendanceLeavesService.saveLeaveBalance(
      actor(req, session),
      dto,
    );
  }

  @Post('annual-leave-deferrals')
  @Roles({ leaveBalance: ['create'] }, 'organizationSlug')
  @ApiOperation({ summary: '記錄特休遞延協議' })
  createAnnualLeaveDeferral(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CreateAttendanceAnnualLeaveDeferralDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceLeavesService.createAnnualLeaveDeferral(
      actor(req, session),
      dto,
    );
  }

  @Delete('annual-leave-deferrals')
  @Roles({ leaveBalance: ['delete'] }, 'organizationSlug')
  @ApiOperation({ summary: '批次撤銷特休遞延協議' })
  deleteAnnualLeaveDeferrals(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.attendanceLeavesService.deleteAnnualLeaveDeferrals(
      actor(req, session),
      ids,
    );
  }

  @Delete('annual-leave-deferrals/:id')
  @Roles({ leaveBalance: ['delete'] }, 'organizationSlug')
  @ApiOperation({ summary: '撤銷特休遞延協議' })
  deleteAnnualLeaveDeferral(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceLeavesService.deleteAnnualLeaveDeferral(
      actor(req, session),
      id,
    );
  }

  @Get('holiday-substitutes')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '國定假日遇例休應補假' })
  holidaySubstitutes(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceHolidaySubstitutePaginationQueryDto,
  ): Promise<AttendanceHolidaySubstitutesResponseDto> {
    return this.attendanceLeavesService.holidaySubstitutes(
      actor(req, session),
      query,
    );
  }

  @Get('holiday-substitutes/export.csv')
  @Roles({ shift: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出國定假日遇例休應補假 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportHolidaySubstitutes(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceHolidaySubstituteExportQueryDto,
  ): Promise<StreamableFile> {
    const csv =
      await this.attendanceHolidaySubstituteCsvService.holidaySubstitutes(
        actor(req, session),
        query,
      );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="attendance-holiday-substitutes.csv"',
    });
  }

  @Post('holiday-substitutes')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '指定補假日' })
  createHolidaySubstitute(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CreateAttendanceHolidaySubstituteDto,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceLeavesService.createHolidaySubstitute(
      actor(req, session),
      dto,
    );
  }

  @Delete('holiday-substitutes')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '批次撤銷補假日' })
  deleteHolidaySubstitutes(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() { ids }: IdsDto,
  ): Promise<void> {
    return this.attendanceLeavesService.deleteHolidaySubstitutes(
      actor(req, session),
      ids,
    );
  }

  @Delete('holiday-substitutes/:id')
  @Roles({ shift: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '撤銷補假日' })
  deleteHolidaySubstitute(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceLeavesService.deleteHolidaySubstitute(
      actor(req, session),
      id,
    );
  }
}
