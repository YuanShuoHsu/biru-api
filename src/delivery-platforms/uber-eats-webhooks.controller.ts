import type { Request } from 'express';

import {
  Body,
  Controller,
  Headers,
  HttpCode,
  NotFoundException,
  Post,
  type RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { DeliveryOrdersService } from './delivery-orders.service.js';
import { DeliveryPlatformsService } from './delivery-platforms.service.js';
import { UberEatsService } from './uber-eats.service.js';

const ORDER_EVENTS = ['orders.notification', 'orders.scheduled.notification'];
const CANCEL_EVENTS = ['orders.cancel', 'orders.failure'];

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

// https://developer.uber.com/docs/eats/guides/webhooks
@AllowAnonymous()
@Controller('delivery-platforms/uber-eats/webhooks')
export class UberEatsWebhooksController {
  constructor(
    private readonly deliveryOrdersService: DeliveryOrdersService,
    private readonly deliveryPlatformsService: DeliveryPlatformsService,
    private readonly uberEatsService: UberEatsService,
  ) {}

  @Post()
  @HttpCode(200)
  @SkipThrottle()
  @ApiExcludeEndpoint()
  async receive(
    @Req() { rawBody }: RawBodyRequest<Request>,
    @Headers('x-uber-signature') signature: string | undefined,
    @Body() body: Record<string, unknown>,
  ): Promise<void> {
    if (!this.uberEatsService.isAvailable) throw new NotFoundException();
    if (!this.uberEatsService.verifySignature(rawBody, signature))
      throw new UnauthorizedException();

    const type = textOf(body.event_type);
    const meta = (body.meta ?? {}) as Record<string, unknown>;
    const externalOrderId = textOf(meta.resource_id);
    if (!externalOrderId) return;

    // 處理完才回 200：失敗時回 5xx，Uber 會重送
    if (ORDER_EVENTS.includes(type))
      await this.deliveryPlatformsService.receiveUberOrder(
        textOf(meta.user_id),
        externalOrderId,
      );
    else if (CANCEL_EVENTS.includes(type))
      await this.deliveryOrdersService.cancel(
        'UberEats',
        { externalOrderId },
        'Uber Eats 取消訂單',
      );
  }
}
