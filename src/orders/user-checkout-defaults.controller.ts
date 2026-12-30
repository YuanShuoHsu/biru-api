import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { CheckoutDefaultsService } from './checkout-defaults.service.js';
import { CheckoutDefaultsDto } from './dto/checkout-defaults.dto.js';

@ApiBearerAuth()
@ApiTags('orders')
@Controller('users/me/checkout-defaults')
export class UserCheckoutDefaultsController {
  constructor(
    private readonly checkoutDefaultsService: CheckoutDefaultsService,
  ) {}

  @Get()
  @ApiOkResponse({ type: CheckoutDefaultsDto })
  @ApiOperation({ summary: '查詢我上次結帳選的發票與付款方式' })
  find(@Session() session: UserSession): Promise<CheckoutDefaultsDto> {
    return this.checkoutDefaultsService.findForUser(session.user.id);
  }
}
