import {
  Controller,
  HttpCode,
  Param,
  ParseBoolPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';

import type { Auth } from '../auth/index.js';
import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';
import { OrderReceiptResponseDto } from '../orders/dto/order-response.dto.js';
import { toOrderViewer } from '../orders/orders.service.js';

import { EcpayOrderCancellationService } from './services/ecpay-order-cancellation.service.js';

@AllowAnonymous()
@ApiTags('orders')
@Controller('organizations/:organizationSlug/orders/:orderId/cancellation')
export class EcpayOrderCancellationController {
  constructor(
    private readonly ecpayOrderCancellationService: EcpayOrderCancellationService,
  ) {}

  @Post()
  @HttpCode(200)
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 10, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 60, ttl: hours(1) },
  })
  @ApiOperation({
    summary:
      '下單者取消還沒付款的線上付款訂單，或在開始製作前取消預約自取的訂單並全額退款（重複送出不會重複退款）；取消前查到已付款時不取消，回傳已付款的訂單',
  })
  @ApiQuery({ name: 'accessToken', required: false, type: String })
  @ApiQuery({
    description:
      '只取消還沒付款的訂單：已付款或已結束的訂單不動、直接回傳，查不到付款結果時回 503（paymentResultUnknown）、不取消',
    name: 'unpaidOnly',
    required: false,
    type: Boolean,
  })
  @ApiOkResponse({
    type: OrderReceiptResponseDto,
    description: 'cancellationPending 為 true 時，款項是否退回還在確認',
  })
  cancel(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Query('accessToken') accessToken: string | undefined,
    @Query('unpaidOnly', new ParseBoolPipe({ optional: true }))
    unpaidOnly: boolean | undefined,
    @Session() session: UserSession<Auth> | null,
  ): Promise<OrderReceiptResponseDto> {
    return this.ecpayOrderCancellationService.cancel(
      organizationSlug,
      orderId,
      toOrderViewer(session),
      accessToken || null,
      unpaidOnly,
    );
  }
}
