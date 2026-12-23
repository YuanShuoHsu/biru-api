import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { MyPrepaidPurchaseResponseDto } from './dto/prepaid-plan-response.dto.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';

@ApiTags('prepaid-plans')
@Controller('users/me/prepaid-purchases')
export class MyPrepaidPurchasesController {
  constructor(private readonly prepaidPlansService: PrepaidPlansService) {}

  @Get()
  @ApiOperation({ summary: '我買的預購券與每張券的狀態' })
  findMine(
    @Session() session: UserSession,
  ): Promise<MyPrepaidPurchaseResponseDto[]> {
    return this.prepaidPlansService.findMine(session.user.id);
  }
}
