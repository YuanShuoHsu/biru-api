import { Body, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Roles } from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { actor } from './attendance-actor.js';
import { AttendanceFoodHygieneService } from './attendance-food-hygiene.service.js';
import {
  AttendanceHealthCheckResponseDto,
  AttendanceHygieneTrainingResponseDto,
  AttendanceHygieneTrainingsResponseDto,
  SaveAttendanceHealthCheckDto,
  SaveAttendanceHygieneTrainingDto,
} from './dto/attendance-food-hygiene.dto.js';

@ApiTags('attendance')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/attendance')
export class AttendanceFoodHygieneController {
  constructor(
    private readonly attendanceFoodHygieneService: AttendanceFoodHygieneService,
  ) {}

  @Get('employees/:employeeId/health-checks')
  @Roles({ employee: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '員工的健康檢查合格紀錄' })
  healthChecks(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('employeeId') employeeId: string,
  ): Promise<AttendanceHealthCheckResponseDto[]> {
    return this.attendanceFoodHygieneService.healthChecks(
      actor(req, session),
      employeeId,
    );
  }

  @Post('employees/:employeeId/health-checks')
  @Roles({ employee: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '登記員工的健康檢查合格日期',
    description: '只記檢查合格的日期，檢查報告由門市另外保管',
  })
  createHealthCheck(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('employeeId') employeeId: string,
    @Body() dto: SaveAttendanceHealthCheckDto,
  ): Promise<AttendanceHealthCheckResponseDto> {
    return this.attendanceFoodHygieneService.createHealthCheck(
      actor(req, session),
      employeeId,
      dto,
    );
  }

  @Patch('health-checks/:id')
  @Roles({ employee: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '更正健康檢查合格日期' })
  updateHealthCheck(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: SaveAttendanceHealthCheckDto,
  ): Promise<AttendanceHealthCheckResponseDto> {
    return this.attendanceFoodHygieneService.updateHealthCheck(
      actor(req, session),
      id,
      dto,
    );
  }

  @Post('health-checks/:id/void')
  @Roles({ employee: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '作廢登記錯誤的健康檢查紀錄' })
  voidHealthCheck(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceHealthCheckResponseDto> {
    return this.attendanceFoodHygieneService.voidHealthCheck(
      actor(req, session),
      id,
    );
  }

  @Get('employees/:employeeId/hygiene-trainings')
  @Roles({ employee: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '員工的衛生教育訓練紀錄' })
  hygieneTrainings(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('employeeId') employeeId: string,
  ): Promise<AttendanceHygieneTrainingsResponseDto> {
    return this.attendanceFoodHygieneService.hygieneTrainings(
      actor(req, session),
      employeeId,
    );
  }

  @Post('employees/:employeeId/hygiene-trainings')
  @Roles({ employee: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '登記員工的衛生教育訓練' })
  createHygieneTraining(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('employeeId') employeeId: string,
    @Body() dto: SaveAttendanceHygieneTrainingDto,
  ): Promise<AttendanceHygieneTrainingResponseDto> {
    return this.attendanceFoodHygieneService.createHygieneTraining(
      actor(req, session),
      employeeId,
      dto,
    );
  }

  @Patch('hygiene-trainings/:id')
  @Roles({ employee: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '更正衛生教育訓練紀錄' })
  updateHygieneTraining(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
    @Body() dto: SaveAttendanceHygieneTrainingDto,
  ): Promise<AttendanceHygieneTrainingResponseDto> {
    return this.attendanceFoodHygieneService.updateHygieneTraining(
      actor(req, session),
      id,
      dto,
    );
  }

  @Post('hygiene-trainings/:id/void')
  @Roles({ employee: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '作廢登記錯誤的衛生教育訓練紀錄' })
  voidHygieneTraining(
    @Req() req: AuthRequest,
    @Session() session: UserSession,
    @Param('id') id: string,
  ): Promise<AttendanceHygieneTrainingResponseDto> {
    return this.attendanceFoodHygieneService.voidHygieneTraining(
      actor(req, session),
      id,
    );
  }
}
