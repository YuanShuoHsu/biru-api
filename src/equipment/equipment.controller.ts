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

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import {
  CreateEquipmentMaintenanceLogDto,
  EquipmentMaintenanceLogListResponseDto,
  EquipmentMaintenanceLogResponseDto,
} from './dto/equipment-maintenance-log.dto.js';
import {
  CreateEquipmentDto,
  CreateEquipmentMaintenanceTaskDto,
  EquipmentListResponseDto,
  EquipmentMaintenanceDueQueryDto,
  EquipmentMaintenanceDueResponseDto,
  EquipmentMaintenanceTaskResponseDto,
  EquipmentPaginationQueryDto,
  EquipmentQueryDto,
  EquipmentResponseDto,
  UpdateEquipmentDto,
  UpdateEquipmentMaintenanceTaskDto,
} from './dto/equipment.dto.js';
import { EquipmentService } from './equipment.service.js';

@ApiTags('equipment')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/equipment')
export class EquipmentController {
  constructor(private readonly equipmentService: EquipmentService) {}

  @Get()
  @Roles({ equipment: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: EquipmentListResponseDto })
  @ApiOperation({ summary: '查詢門市設備與其保養項目' })
  findAll(
    @OrganizationId() organizationId: string,
    @Query() query: EquipmentPaginationQueryDto,
  ): Promise<EquipmentListResponseDto> {
    return this.equipmentService.findAll(organizationId, query);
  }

  @Get('maintenance/due')
  @Roles({ equipment: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: [EquipmentMaintenanceDueResponseDto] })
  @ApiOperation({
    summary: '查詢已逾期與指定天數內到期的保養項目，依到期時間排序',
  })
  findDue(
    @OrganizationId() organizationId: string,
    @Query() query: EquipmentMaintenanceDueQueryDto,
  ): Promise<EquipmentMaintenanceDueResponseDto[]> {
    return this.equipmentService.findDue(organizationId, query);
  }

  @Post()
  @Roles({ equipment: ['create'] }, 'organizationSlug')
  @Audit('equipment', { response: true })
  @ApiCreatedResponse({ type: EquipmentResponseDto })
  @ApiOperation({ summary: '新增設備' })
  create(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateEquipmentDto,
  ): Promise<EquipmentResponseDto> {
    return this.equipmentService.create(organizationId, dto);
  }

  @Patch(':equipmentId')
  @Roles({ equipment: ['update'] }, 'organizationSlug')
  @Audit('equipment', { param: 'equipmentId' })
  @ApiOkResponse({ type: EquipmentResponseDto })
  @ApiOperation({ summary: '更新設備' })
  update(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
    @Body() dto: UpdateEquipmentDto,
  ): Promise<EquipmentResponseDto> {
    return this.equipmentService.update(organizationId, equipmentId, dto);
  }

  @Delete(':equipmentId')
  @HttpCode(204)
  @Roles({ equipment: ['delete'] }, 'organizationSlug')
  @Audit('equipment', { param: 'equipmentId' })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除設備，連同其保養項目與紀錄' })
  remove(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
  ): Promise<void> {
    return this.equipmentService.remove(organizationId, equipmentId);
  }

  @Post(':equipmentId/tasks')
  @Roles({ equipment: ['update'] }, 'organizationSlug')
  @Audit(
    { resource: 'equipmentMaintenanceTask', idSource: { response: true } },
    {
      resource: 'equipmentMaintenanceTask',
      idSource: { column: 'taskId', response: true },
      via: { table: 'equipmentMaintenanceTaskMenuItem', ownerColumn: 'taskId' },
    },
  )
  @ApiCreatedResponse({ type: EquipmentMaintenanceTaskResponseDto })
  @ApiOperation({ summary: '新增保養項目，排在最後' })
  createTask(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
    @Body() dto: CreateEquipmentMaintenanceTaskDto,
  ): Promise<EquipmentMaintenanceTaskResponseDto> {
    return this.equipmentService.createTask(organizationId, equipmentId, dto);
  }

  @Patch(':equipmentId/tasks/:taskId')
  @Roles({ equipment: ['update'] }, 'organizationSlug')
  @Audit(
    { resource: 'equipmentMaintenanceTask', idSource: { param: 'taskId' } },
    {
      resource: 'equipmentMaintenanceTask',
      idSource: { column: 'taskId', param: 'taskId' },
      via: { table: 'equipmentMaintenanceTaskMenuItem', ownerColumn: 'taskId' },
    },
  )
  @ApiOkResponse({ type: EquipmentMaintenanceTaskResponseDto })
  @ApiOperation({ summary: '更新保養項目' })
  updateTask(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
    @Param('taskId') taskId: string,
    @Body() dto: UpdateEquipmentMaintenanceTaskDto,
  ): Promise<EquipmentMaintenanceTaskResponseDto> {
    return this.equipmentService.updateTask(
      organizationId,
      equipmentId,
      taskId,
      dto,
    );
  }

  @Delete(':equipmentId/tasks/:taskId')
  @HttpCode(204)
  @Roles({ equipment: ['update'] }, 'organizationSlug')
  @Audit('equipmentMaintenanceTask', { param: 'taskId' })
  @ApiNoContentResponse()
  @ApiOperation({ summary: '刪除保養項目，連同其紀錄' })
  removeTask(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
    @Param('taskId') taskId: string,
  ): Promise<void> {
    return this.equipmentService.removeTask(
      organizationId,
      equipmentId,
      taskId,
    );
  }

  @Get(':equipmentId/tasks/:taskId/logs')
  @Roles({ equipment: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: EquipmentMaintenanceLogListResponseDto })
  @ApiOperation({ summary: '查詢保養紀錄，新的在前' })
  findLogs(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
    @Param('taskId') taskId: string,
    @Query() query: EquipmentQueryDto,
  ): Promise<EquipmentMaintenanceLogListResponseDto> {
    return this.equipmentService.findLogs(
      organizationId,
      equipmentId,
      taskId,
      query,
    );
  }

  @Post(':equipmentId/tasks/:taskId/logs')
  @Roles({ equipment: ['maintain'] }, 'organizationSlug')
  @Audit('equipmentMaintenanceLog', { response: true })
  @ApiCreatedResponse({ type: EquipmentMaintenanceLogResponseDto })
  @ApiOperation({ summary: '記錄完成一次保養' })
  createLog(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
    @Param('taskId') taskId: string,
    @Session() session: UserSession,
    @Body() dto: CreateEquipmentMaintenanceLogDto,
  ): Promise<EquipmentMaintenanceLogResponseDto> {
    return this.equipmentService.createLog(
      organizationId,
      equipmentId,
      taskId,
      session.user.id,
      dto,
    );
  }

  @Delete(':equipmentId/tasks/:taskId/logs/:logId')
  @HttpCode(204)
  @Roles({ equipment: ['update'] }, 'organizationSlug')
  @Audit('equipmentMaintenanceLog', { param: 'logId' })
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '刪除登記錯的保養紀錄（無法還原），下次保養時間依剩下的紀錄重算',
  })
  removeLog(
    @OrganizationId() organizationId: string,
    @Param('equipmentId') equipmentId: string,
    @Param('taskId') taskId: string,
    @Param('logId') logId: string,
  ): Promise<void> {
    return this.equipmentService.removeLog(
      organizationId,
      equipmentId,
      taskId,
      logId,
    );
  }
}
