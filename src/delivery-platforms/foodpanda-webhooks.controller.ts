import type { Response } from 'express';

import {
  Body,
  Controller,
  Headers,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { DeliveryOrdersService } from './delivery-orders.service.js';
import {
  DeliveryOrderRejectedError,
  type DeliveryOrderRejection,
} from './delivery-platform-order.js';
import { DeliveryPlatformsService } from './delivery-platforms.service.js';
import { type FoodpandaOrder, FoodpandaService } from './foodpanda.service.js';

const REJECT_REASONS: Record<DeliveryOrderRejection, string> = {
  invalidOrder: 'MENU_ACCOUNT_SETTINGS',
  itemUnavailable: 'ITEM_UNAVAILABLE',
};

const isOrder = (body: unknown): body is FoodpandaOrder => {
  const { code, products, token } = (body ?? {}) as Record<string, unknown>;

  return (
    typeof code === 'string' &&
    typeof token === 'string' &&
    Array.isArray(products) &&
    products.length > 0
  );
};

// https://integration.foodpanda.com/en/documentation/
@AllowAnonymous()
@ApiExcludeController()
@SkipThrottle()
@Controller('delivery-platforms/foodpanda')
export class FoodpandaWebhooksController {
  private readonly logger = new Logger(FoodpandaWebhooksController.name);

  constructor(
    private readonly deliveryOrdersService: DeliveryOrdersService,
    private readonly deliveryPlatformsService: DeliveryPlatformsService,
    private readonly foodpandaService: FoodpandaService,
  ) {}

  private authorize(authorization: string | undefined): void {
    if (!this.foodpandaService.isAvailable) throw new NotFoundException();
    if (!this.foodpandaService.verifyAuthorization(authorization))
      throw new UnauthorizedException();
  }

  @Post('order/:remoteId')
  async receive(
    @Headers('authorization') authorization: string | undefined,
    @Param('remoteId') remoteId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    this.authorize(authorization);

    const reject = (message: string, reason = 'TECHNICAL_PROBLEM') =>
      res.status(400).json({ message, reason });
    if (!isOrder(body)) {
      reject('Order is malformed');
      return;
    }
    // 測試單不能進廚房，也不能開發票
    if (body.test) {
      res.json({ remoteResponse: { remoteOrderId: body.token } });
      return;
    }

    try {
      const orderId = await this.deliveryPlatformsService.receiveFoodpandaOrder(
        remoteId,
        body,
      );
      if (orderId) res.json({ remoteResponse: { remoteOrderId: orderId } });
      else reject('Store is not enabled');
    } catch (error) {
      if (!(error instanceof DeliveryOrderRejectedError)) throw error;

      this.logger.error(
        `foodpanda 訂單 ${body.code} 無法成立：${error.message}`,
      );
      reject(error.message, REJECT_REASONS[error.reason]);
    }
  }

  @Put('remoteId/:remoteId/remoteOrder/:remoteOrderId/posOrderStatus')
  async updateStatus(
    @Headers('authorization') authorization: string | undefined,
    @Param('remoteOrderId') remoteOrderId: string,
    @Body() body: Record<string, unknown>,
  ): Promise<void> {
    this.authorize(authorization);

    if (body.status === 'ORDER_CANCELLED')
      await this.deliveryOrdersService.cancel(
        'Foodpanda',
        { orderId: remoteOrderId },
        'foodpanda 取消訂單',
      );
  }
}
