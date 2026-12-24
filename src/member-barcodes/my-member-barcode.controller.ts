import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import {
  MemberBarcodeResponseDto,
  MemberBarcodeStatusResponseDto,
} from './dto/member-barcode.dto.js';
import { MemberBarcodesService } from './member-barcodes.service.js';

@ApiTags('member-barcodes')
@Controller('users/me/member-barcode')
export class MyMemberBarcodeController {
  constructor(private readonly memberBarcodesService: MemberBarcodesService) {}

  @Get()
  @ApiOkResponse({ type: MemberBarcodeResponseDto })
  @ApiOperation({ summary: '取得一組新的會員條碼，1 分鐘內有效、只能用一次' })
  issue(@Session() session: UserSession): Promise<MemberBarcodeResponseDto> {
    return this.memberBarcodesService.issue(session.user.id);
  }

  @Post('reset')
  @HttpCode(200)
  @ApiOkResponse({ type: MemberBarcodeResponseDto })
  @ApiOperation({ summary: '重設會員條碼：還沒過期的條碼全部失效' })
  reset(@Session() session: UserSession): Promise<MemberBarcodeResponseDto> {
    return this.memberBarcodesService.reset(session.user.id);
  }

  @Get(':nonce')
  @ApiOkResponse({ type: MemberBarcodeStatusResponseDto })
  @ApiOperation({ summary: '查詢自己的某一組會員條碼是否已使用' })
  status(
    @Param('nonce') nonce: string,
    @Session() session: UserSession,
  ): Promise<MemberBarcodeStatusResponseDto> {
    return this.memberBarcodesService.status(session.user.id, nonce);
  }
}
