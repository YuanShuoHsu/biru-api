import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { AdminReservationsService } from './admin-reservations.service.js';
import {
  AdminReservationsQueryDto,
  AdminReservationsResponseDto,
  MoveReservationDto,
  OverdueReservationDayDto,
  ReservedTableDto,
} from './dto/admin-reservation.dto.js';
import { ReservationErrorResponseDto } from './dto/reservation.dto.js';
import { ReservationSlipsService } from './reservation-slips.service.js';
import {
  STAFF_RESERVATION_STATUSES,
  type StaffReservationStatus,
} from './reservation-transitions.js';

@ApiTags('reservations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/reservations/admin')
export class AdminReservationsController {
  constructor(
    private readonly adminReservationsService: AdminReservationsService,
    private readonly reservationSlipsService: ReservationSlipsService,
  ) {}

  @Get()
  @Roles({ reservation: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '後台某個營業日的訂位' })
  @ApiOkResponse({ type: AdminReservationsResponseDto })
  findDay(
    @OrganizationId() organizationId: string,
    @Query() { date }: AdminReservationsQueryDto,
  ): Promise<AdminReservationsResponseDto> {
    return this.adminReservationsService.findDay(organizationId, date);
  }

  @Get('overdue-days')
  @Roles({ reservation: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '今天以前還有逾時訂位沒處理的營業日' })
  @ApiOkResponse({ type: OverdueReservationDayDto, isArray: true })
  findOverdueDays(
    @OrganizationId() organizationId: string,
  ): Promise<OverdueReservationDayDto[]> {
    return this.adminReservationsService.findOverdueDays(organizationId);
  }

  @Get('tables')
  @Roles({ reservation: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '每張桌今天的下一筆訂位，與現在能不能安排現場顧客' })
  @ApiOkResponse({ type: ReservedTableDto, isArray: true })
  findTables(
    @OrganizationId() organizationId: string,
  ): Promise<ReservedTableDto[]> {
    return this.adminReservationsService.findTables(organizationId);
  }

  @Patch(':reservationId/tables')
  @HttpCode(204)
  @Roles({ reservation: ['update'] }, 'organizationSlug')
  @Audit({
    resource: 'reservation',
    idSource: { param: 'reservationId' },
    via: { table: 'reservationTable', ownerColumn: 'reservationId' },
  })
  @ApiOperation({
    summary: '換桌',
    description: '還沒入座的會寄信告訴顧客新的桌號',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ReservationErrorResponseDto })
  move(
    @OrganizationId() organizationId: string,
    @Param('reservationId') reservationId: string,
    @Body() { tableNumbers }: MoveReservationDto,
  ): Promise<void> {
    return this.adminReservationsService.move(
      organizationId,
      reservationId,
      tableNumbers,
    );
  }

  @Patch(':reservationId/transitions/:status')
  @HttpCode(204)
  @Roles({ reservation: ['update'] }, 'organizationSlug')
  @Audit('reservation', { param: 'reservationId' })
  @ApiOperation({
    summary: '入座／未到／取消',
    description:
      '超過遲到保留時間才能標記未到，標記後記點並通知顧客，門市那段時間不營業時不能標記；未到可以補入座（事後也可以），誤按入座在結束前可以退回已訂位，誤按已離席可以退回入座',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ReservationErrorResponseDto })
  transition(
    @OrganizationId() organizationId: string,
    @Param('reservationId') reservationId: string,
    @Param('status', new ParseEnumPipe(STAFF_RESERVATION_STATUSES))
    status: StaffReservationStatus,
  ): Promise<void> {
    return this.adminReservationsService.transition(
      organizationId,
      reservationId,
      status,
    );
  }

  @Patch(':reservationId/departure')
  @HttpCode(204)
  @Roles({ reservation: ['update'] }, 'organizationSlug')
  @Audit('reservation', { param: 'reservationId' })
  @ApiOperation({
    summary: '已離席',
    description:
      '顧客提早離開時釋出桌位，不按就照原本的時間釋出；按錯可以用入座退回，桌子已被訂走時只占用到下一組開始',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ReservationErrorResponseDto })
  depart(
    @OrganizationId() organizationId: string,
    @Param('reservationId') reservationId: string,
  ): Promise<void> {
    return this.adminReservationsService.depart(organizationId, reservationId);
  }

  @Post(':reservationId/slip')
  @HttpCode(204)
  @Roles({ reservation: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '補印預約小單',
    description:
      '開店後會自動印出，卡紙或沒收到結果時才需要；發票機離線時回 409，恢復連線後會自動補印還沒印出的',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: '不是已訂位，或發票機沒設定、離線' })
  reprintSlip(
    @OrganizationId() organizationId: string,
    @Param('reservationId') reservationId: string,
  ): Promise<void> {
    return this.reservationSlipsService.reprint(organizationId, reservationId);
  }
}
