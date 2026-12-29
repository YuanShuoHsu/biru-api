import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';

import { PartnerResultsPageDto } from './dto/partner-results.dto.js';
import { PartnerResultsService } from './partner-results.service.js';

@ApiTags('partner-results')
@AllowAnonymous()
@Throttle({
  [ANONYMOUS_THROTTLER]: { limit: 20, ttl: minutes(1) },
  [HOURLY_THROTTLER]: { limit: 100, ttl: hours(1) },
})
@Controller('partner-results')
export class PartnerResultsController {
  constructor(private readonly partnerResultsService: PartnerResultsService) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '合作對象用祕密連結看自己的成效；只有彙總數字，沒有顧客資料',
  })
  @ApiOkResponse({ type: PartnerResultsPageDto })
  getResults(@Param('token') token: string): Promise<PartnerResultsPageDto> {
    return this.partnerResultsService.getResults(token);
  }
}
