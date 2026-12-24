import { Controller, Get, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { CurrentTabletResponseDto } from './dto/tablet.dto.js';
import {
  setTabletDeviceCookie,
  tabletSocketToken,
} from './tablet-credentials.js';
import {
  type AuthenticatedTablet,
  CurrentTablet,
  RequireTablet,
} from './tablet-device.guard.js';
import { TabletsService } from './tablets.service.js';

@AllowAnonymous()
@ApiTags('tablets')
@Controller('tablets')
export class CurrentTabletController {
  constructor(private readonly tabletsService: TabletsService) {}

  @Get('current')
  @RequireTablet()
  @ApiOkResponse({ type: CurrentTabletResponseDto })
  @ApiOperation({
    summary: '平板以裝置憑證 cookie 取得自己綁定的門市與用途，並延長憑證期限',
  })
  async current(
    @CurrentTablet() tablet: AuthenticatedTablet,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CurrentTabletResponseDto> {
    await this.tabletsService.touch(tablet.id);
    setTabletDeviceCookie(res, tablet.credential);

    return {
      id: tablet.id,
      name: tablet.name,
      purpose: tablet.purpose,
      organizationSlug: tablet.organizationSlug,
      organizationName: tablet.organizationName,
      dineInTableCount: tablet.dineInTableCount,
      tableNumbers: await this.tabletsService.findTableNumbers(
        tablet.organizationId,
      ),
      socketToken: tabletSocketToken(tablet.id),
    };
  }
}
