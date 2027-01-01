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

import {
  OrganizationMember,
  Roles,
} from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { actor } from './attendance-actor.js';
import { AttendanceParentalReturnCsvService } from './attendance-parental-return-csv.service.js';
import { AttendanceParentalService } from './attendance-parental.service.js';
import { AssignAttendanceParentalChildDto } from './dto/assign-attendance-parental-child.dto.js';
import { AttendanceIdResponseDto } from './dto/attendance-id-response.dto.js';
import { AttendanceLeaveCaseRecordResponseDto } from './dto/attendance-leave-case-response.dto.js';
import { AttendanceParentalChildPaginationQueryDto } from './dto/attendance-parental-child-pagination-query.dto.js';
import {
  AttendanceParentalChildRecordResponseDto,
  AttendanceParentalChildrenResponseDto,
} from './dto/attendance-parental-child-response.dto.js';
import {
  AttendanceParentalReturnExportQueryDto,
  AttendanceParentalReturnPaginationQueryDto,
} from './dto/attendance-parental-return-pagination-query.dto.js';
import {
  AttendanceParentalReturnRecordResponseDto,
  AttendanceParentalReturnsResponseDto,
} from './dto/attendance-parental-return-response.dto.js';
import { CreateAttendanceParentalChildDto } from './dto/create-attendance-parental-child.dto.js';
import { CreateAttendanceParentalReturnDto } from './dto/create-attendance-parental-return.dto.js';
import { ReviewAttendanceRequestDto } from './dto/review-attendance-request.dto.js';
import { UpdateAttendanceParentalChildDto } from './dto/update-attendance-parental-child.dto.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance')
export class AttendanceParentalController {
  constructor(
    private readonly attendanceParentalReturnCsvService: AttendanceParentalReturnCsvService,
    private readonly attendanceParentalService: AttendanceParentalService,
  ) {}

  @Get('children')
  @Roles({ parentalChild: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '全店育兒子女資料' })
  children(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceParentalChildPaginationQueryDto,
  ): Promise<AttendanceParentalChildrenResponseDto> {
    return this.attendanceParentalService.parentalChildren(
      actor(req, session),
      query,
      false,
    );
  }

  @Get('me/children')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我的育兒子女資料' })
  myChildren(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceParentalChildPaginationQueryDto,
  ): Promise<AttendanceParentalChildrenResponseDto> {
    return this.attendanceParentalService.parentalChildren(
      actor(req, session),
      query,
      true,
    );
  }

  @Post('children')
  @Roles({ parentalChild: ['create'] }, 'organizationSlug')
  @ApiOperation({ summary: '核定育兒子女資料' })
  createChild(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Body() dto: CreateAttendanceParentalChildDto,
  ): Promise<AttendanceParentalChildRecordResponseDto> {
    return this.attendanceParentalService.createParentalChild(
      actor(req, session),
      dto,
    );
  }

  @Patch('children/:id')
  @Roles({ parentalChild: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '更正子女資料，已有育兒案件時一併重驗期間' })
  updateChild(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: UpdateAttendanceParentalChildDto,
  ): Promise<AttendanceParentalChildRecordResponseDto> {
    return this.attendanceParentalService.updateParentalChild(
      actor(req, session),
      id,
      dto,
    );
  }

  @Delete('children/:id')
  @Roles({ parentalChild: ['delete'] }, 'organizationSlug')
  @ApiOperation({ summary: '刪除尚未被請假案件使用的子女資料' })
  deleteChild(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceIdResponseDto> {
    return this.attendanceParentalService.deleteParentalChild(
      actor(req, session),
      id,
    );
  }

  @Patch('leave-cases/:id/child')
  @Roles({ leaveCase: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '將既有育兒案件歸入核定子女' })
  assignChild(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: AssignAttendanceParentalChildDto,
  ): Promise<AttendanceLeaveCaseRecordResponseDto> {
    return this.attendanceParentalService.assignParentalChild(
      actor(req, session),
      id,
      dto,
    );
  }

  @Get('return-requests')
  @Roles({ parentalReturn: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '全店提前恢復上班申請' })
  returnRequests(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceParentalReturnPaginationQueryDto,
  ): Promise<AttendanceParentalReturnsResponseDto> {
    return this.attendanceParentalService.parentalReturns(
      actor(req, session),
      query,
      false,
    );
  }

  @Get('return-requests/export.csv')
  @Roles({ parentalReturn: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出全店提前恢復上班申請 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportReturnRequests(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceParentalReturnExportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.attendanceParentalReturnCsvService.parentalReturns(
      actor(req, session),
      query,
    );

    return new StreamableFile(Buffer.from(csv), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="attendance-parental-returns.csv"',
    });
  }

  @Get('me/return-requests')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '我的提前恢復上班申請' })
  myReturnRequests(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Query() query: AttendanceParentalReturnPaginationQueryDto,
  ): Promise<AttendanceParentalReturnsResponseDto> {
    return this.attendanceParentalService.parentalReturns(
      actor(req, session),
      query,
      true,
    );
  }

  @Post('requests/:id/return')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '申請提前恢復上班' })
  createReturn(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: CreateAttendanceParentalReturnDto,
  ): Promise<AttendanceParentalReturnRecordResponseDto> {
    return this.attendanceParentalService.createParentalReturn(
      actor(req, session),
      id,
      dto,
    );
  }

  @Patch('return-requests/:id/review')
  @Roles({ parentalReturn: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '核准或拒絕提前恢復上班申請' })
  reviewReturn(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: ReviewAttendanceRequestDto,
  ): Promise<AttendanceParentalReturnRecordResponseDto> {
    return this.attendanceParentalService.reviewParentalReturn(
      actor(req, session),
      id,
      dto,
    );
  }

  @Patch('return-requests/:id/withdraw')
  @OrganizationMember('organizationSlug')
  @ApiOperation({ summary: '撤回提前恢復上班申請' })
  withdrawReturn(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceParentalReturnRecordResponseDto> {
    return this.attendanceParentalService.withdrawParentalReturn(
      actor(req, session),
      id,
    );
  }
}
