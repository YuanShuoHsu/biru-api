import {
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';

import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';

import {
  PollTabletPairingDto,
  TabletPairingPollResponseDto,
  TabletPairingResponseDto,
} from './dto/tablet-pairing.dto.js';
import {
  setTabletDeviceCookie,
  TABLET_DEVICE_COOKIE,
} from './tablet-credentials.js';
import { TabletsService } from './tablets.service.js';

@AllowAnonymous()
@ApiTags('tablets')
@Controller('tablet-pairings')
export class TabletPairingsController {
  constructor(private readonly tabletsService: TabletsService) {}

  @Post()
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiCreatedResponse({ type: TabletPairingResponseDto })
  @ApiOperation({ summary: '平板取得綁定代碼，10 分鐘內有效' })
  create(): Promise<TabletPairingResponseDto> {
    return this.tabletsService.createPairing();
  }

  // 帶著 256-bit 的 pollSecret 才查得到，沒有可猜的空間；掛防猜測的限流會讓同店多台平板輪詢到一半被擋
  @Post(':pairingId/poll')
  @HttpCode(200)
  @ApiOkResponse({ type: TabletPairingPollResponseDto })
  @ApiOperation({
    summary: '平板輪詢綁定結果：門市擁有者核准後以 cookie 發出裝置憑證',
  })
  async poll(
    @Param('pairingId') pairingId: string,
    @Body() { pollSecret }: PollTabletPairingDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TabletPairingPollResponseDto> {
    const previousCredential: unknown = req.cookies?.[TABLET_DEVICE_COOKIE];
    const { credential, response } = await this.tabletsService.poll(
      pairingId,
      pollSecret,
      typeof previousCredential === 'string' ? previousCredential : undefined,
    );
    if (credential) setTabletDeviceCookie(res, credential);

    return response;
  }
}
