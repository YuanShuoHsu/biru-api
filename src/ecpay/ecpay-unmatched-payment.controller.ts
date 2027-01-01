import { EcpayUnmatchedPaymentService } from './services/ecpay-unmatched-payment.service.js';

import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Roles } from '../menus/decorators/roles.decorator.js';

@ApiTags('orders')
@Controller('organizations/:organizationSlug/ecpay/unmatched-payments')
export class EcpayUnmatchedPaymentController {
  constructor(
    private readonly ecpayUnmatchedPaymentService: EcpayUnmatchedPaymentService,
  ) {}

  @Post(':merchantTradeNo/refunded')
  @HttpCode(204)
  @Roles({ paymentRefund: ['confirm'] }, 'organizationSlug')
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: '這筆付款沒有在等待人工退款' })
  @ApiOperation({
    summary:
      '擁有者在付款平台退完後，把沒有認列的款項標記為已退款（只限待人工退款或自動退刷失敗的款項，只能結案一次）',
  })
  confirmRefunded(
    @Param('organizationSlug') organizationSlug: string,
    @Param('merchantTradeNo') merchantTradeNo: string,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.ecpayUnmatchedPaymentService.confirmRefunded(
      organizationSlug,
      merchantTradeNo,
      session.user.id,
    );
  }
}
