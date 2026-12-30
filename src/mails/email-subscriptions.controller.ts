import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Redirect,
} from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { UnsubscribeQueryDto } from './dto/unsubscribe-query.dto.js';
import { MailsService } from './mails.service.js';

@AllowAnonymous()
@ApiTags('email-subscriptions')
@Controller('email-subscriptions/unsubscribe')
export class EmailSubscriptionsController {
  constructor(private readonly mailsService: MailsService) {}

  // https://datatracker.ietf.org/doc/html/rfc8058
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '免登入取消訂閱行銷信（信箱的一鍵取消也打這裡）' })
  @ApiNoContentResponse()
  unsubscribe(@Query() { token }: UnsubscribeQueryDto): Promise<void> {
    return this.mailsService.unsubscribe(token);
  }

  // 只開啟連結不能取消：信箱的安全掃描會自動開啟信裡的連結
  @Get()
  @Redirect()
  @ApiOperation({ summary: '轉到前台的取消訂閱確認頁' })
  confirm(@Query() { token }: UnsubscribeQueryDto) {
    return { url: this.mailsService.unsubscribePageUrl(token) };
  }
}
