import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { UnseenVouchersDto, ViewVouchersDto } from './dto/my-vouchers.dto.js';
import { MyVouchersService } from './my-vouchers.service.js';

@ApiTags('vouchers')
@Controller('users/me/vouchers')
export class MyVouchersController {
  constructor(private readonly myVouchersService: MyVouchersService) {}

  @Get('unseen')
  @ApiOperation({ summary: '「我的券」裡還沒看過的券' })
  findUnseen(@Session() session: UserSession): Promise<UnseenVouchersDto> {
    return this.myVouchersService.findUnseen(session.user.id);
  }

  @Post('viewed')
  @HttpCode(204)
  @ApiOperation({ summary: '記錄已查看「我的券」' })
  markViewed(
    @Body() { viewedAt }: ViewVouchersDto,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.myVouchersService.markViewed(session.user.id, viewedAt);
  }
}
