import { Body, Controller, HttpCode, Logger, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { EcpayTicketService } from '../ecpay/services/ecpay-ticket.service.js';

import { PrepaidTicketIssueService } from './prepaid-ticket-issue.service.js';

@ApiTags('ecpay')
@Controller('ecpay/ticket')
export class PrepaidTicketNotificationsController {
  private readonly logger = new Logger(
    PrepaidTicketNotificationsController.name,
  );

  constructor(
    private readonly ecpayTicketService: EcpayTicketService,
    private readonly prepaidTicketIssueService: PrepaidTicketIssueService,
  ) {}

  private async handle(kind: string, body: unknown) {
    const merchantTradeNo =
      this.ecpayTicketService.parseNotification(body)?.MerchantTradeNo;
    if (!merchantTradeNo) {
      this.logger.warn(`綠界票券${kind}通知驗證失敗`);

      return this.ecpayTicketService.toNotificationReply(false);
    }

    try {
      if (
        !(await this.prepaidTicketIssueService.syncByMerchantTradeNo(
          merchantTradeNo,
        ))
      )
        this.logger.error(
          `綠界票券${kind}通知找不到對應訂單：${merchantTradeNo}`,
        );

      return this.ecpayTicketService.toNotificationReply(true);
    } catch (error) {
      this.logger.error(
        `綠界票券${kind}通知處理失敗，等綠界重送：${merchantTradeNo}`,
        error,
      );

      return this.ecpayTicketService.toNotificationReply(false);
    }
  }

  // https://developers.ecpay.com.tw/32228/
  @Post('refund')
  @AllowAnonymous()
  @HttpCode(200)
  @SkipThrottle()
  @ApiOperation({ summary: '接收綠界票券退款通知' })
  refund(@Body() body: Record<string, unknown>) {
    return this.handle('退款', body);
  }

  // https://developers.ecpay.com.tw/46921/
  @Post('status')
  @AllowAnonymous()
  @HttpCode(200)
  @SkipThrottle()
  @ApiOperation({ summary: '接收綠界票券使用狀態通知' })
  status(@Body() body: Record<string, unknown>) {
    return this.handle('使用狀態', body);
  }
}
