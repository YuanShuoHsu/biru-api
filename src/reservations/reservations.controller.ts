import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
  IN_STORE_READ_THROTTLE,
} from '../common/constants/throttle.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { ORDER_QR_SESSION_COOKIE } from '../orders/order-qr-token.js';

import {
  CreateReservationDto,
  ReservationAvailabilityQueryDto,
  ReservationAvailabilityResponseDto,
  ReservationDatesResponseDto,
  ReservationErrorResponseDto,
  ReservationResponseDto,
  ReservationTableStatusResponseDto,
  UpdateReservationDto,
} from './dto/reservation.dto.js';
import { ReservationsService } from './reservations.service.js';

const orderQrSessionOf = (req: Request) =>
  req.cookies?.[ORDER_QR_SESSION_COOKIE] as string | undefined;

@ApiTags('reservations')
@ApiParam({ name: 'organizationSlug', type: String })
@ApiConflictResponse({ type: ReservationErrorResponseDto })
@Controller('organizations/:organizationSlug/reservations')
export class ReservationsController {
  constructor(private readonly reservationsService: ReservationsService) {}

  @Get('dates')
  @AllowAnonymous()
  @ApiOperation({ summary: '可以線上訂位的日期與最多人數（公開）' })
  findDates(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<ReservationDatesResponseDto> {
    return this.reservationsService.findDates(organizationSlug);
  }

  @Get('availability')
  @AllowAnonymous()
  @ApiOperation({ summary: '某天各時段是否還有桌可訂（公開）' })
  findAvailability(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: ReservationAvailabilityQueryDto,
  ): Promise<ReservationAvailabilityResponseDto> {
    return this.reservationsService.findAvailability(organizationSlug, query);
  }

  @Get('table')
  @AllowAnonymous()
  @Throttle(IN_STORE_READ_THROTTLE)
  @ApiOperation({
    summary: '掃內用桌號 QR code 後，這張桌現在與當天稍後的訂位',
    description: '須持有該門市的內用桌號點餐 QR session；姓名已遮罩',
  })
  findTableStatus(
    @Param('organizationSlug') organizationSlug: string,
    @Req() req: Request,
  ): Promise<ReservationTableStatusResponseDto> {
    return this.reservationsService.findTableStatus(
      organizationSlug,
      orderQrSessionOf(req),
    );
  }

  @Post('table/check-in')
  @HttpCode(204)
  @AllowAnonymous()
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '訂位客人掃桌上的內用 QR code 報到入座',
    description:
      '訂位人或同行者都可以；開始前 15 分鐘起可報到，併桌掃其中任一桌',
  })
  checkIn(
    @Param('organizationSlug') organizationSlug: string,
    @Req() req: Request,
  ): Promise<void> {
    return this.reservationsService.checkIn(
      organizationSlug,
      orderQrSessionOf(req),
    );
  }

  @Post()
  @ApiForbiddenResponse({ type: ReservationErrorResponseDto })
  @ApiHeader({
    description: '同一次送出重試請帶同一把鍵，重送會回傳既有訂位',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({ summary: '訂位（須登入），系統自動排桌' })
  create(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: CreateReservationDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @Session() session: UserSession,
  ): Promise<ReservationResponseDto> {
    return this.reservationsService.create(
      organizationSlug,
      session.user.id,
      dto,
      idempotencyKey,
    );
  }

  @Get(':reservationId')
  @ApiOperation({ summary: '查詢自己的訂位' })
  findOne(
    @Param('organizationSlug') organizationSlug: string,
    @Param('reservationId') reservationId: string,
    @Session() session: UserSession,
  ): Promise<ReservationResponseDto> {
    return this.reservationsService.findOwn(
      organizationSlug,
      session.user.id,
      reservationId,
    );
  }

  @Patch(':reservationId')
  @ApiOperation({
    summary: '修改自己的訂位',
    description:
      '換時間或人數時重新排桌，排不到就保留原訂位；開始前 2 小時內不能修改',
  })
  update(
    @Param('organizationSlug') organizationSlug: string,
    @Param('reservationId') reservationId: string,
    @Body() dto: UpdateReservationDto,
    @Session() session: UserSession,
  ): Promise<ReservationResponseDto> {
    return this.reservationsService.update(
      organizationSlug,
      session.user.id,
      reservationId,
      dto,
    );
  }

  @Post(':reservationId/keep')
  @HttpCode(200)
  @ApiOperation({ summary: '回覆會準時到，保留訂位' })
  keep(
    @Param('organizationSlug') organizationSlug: string,
    @Param('reservationId') reservationId: string,
    @Session() session: UserSession,
  ): Promise<ReservationResponseDto> {
    return this.reservationsService.keep(
      organizationSlug,
      session.user.id,
      reservationId,
    );
  }

  @Post(':reservationId/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: '取消自己的訂位',
    description: '開始前 60 分鐘內取消記 0.5 次未到',
  })
  cancel(
    @Param('organizationSlug') organizationSlug: string,
    @Param('reservationId') reservationId: string,
    @Session() session: UserSession,
  ): Promise<ReservationResponseDto> {
    return this.reservationsService.cancel(
      organizationSlug,
      session.user.id,
      reservationId,
    );
  }
}
