import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { PublicRedeemableCouponsDto } from './dto/points-response.dto.js';
import { PointsService } from './points.service.js';

@ApiTags('points')
@Controller('points/redeemable-coupons')
export class RedeemableCouponsController {
  constructor(private readonly pointsService: PointsService) {}

  @Get()
  @AllowAnonymous()
  @ApiOperation({
    summary: '貓罐頭可以兌換的優惠券，不看會員的餘額與兌換次數（公開）',
  })
  findAll(): Promise<PublicRedeemableCouponsDto> {
    return this.pointsService.findPublicRedeemables();
  }
}
