import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { MyReservationsResponseDto } from './dto/reservation.dto.js';
import { ReservationsService } from './reservations.service.js';

@ApiTags('reservations')
@Controller('users/me/reservations')
export class MyReservationsController {
  constructor(private readonly reservationsService: ReservationsService) {}

  @Get()
  @ApiOperation({ summary: '我還沒結束的訂位，以及是否暫停線上訂位' })
  findMine(
    @Session() session: UserSession,
  ): Promise<MyReservationsResponseDto> {
    return this.reservationsService.findMine(session.user.id);
  }
}
