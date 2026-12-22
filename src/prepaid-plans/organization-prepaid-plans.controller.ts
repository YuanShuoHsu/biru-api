import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';

import { I18nLang } from 'nestjs-i18n';

import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { toLanguage } from '../common/utils/language.js';
import { CreatePrepaidPurchaseDto } from '../orders/dto/create-prepaid-purchase.dto.js';
import { CreateOrderResponseDto } from '../orders/dto/order-response.dto.js';

import { PrepaidPlanListResponseDto } from './dto/prepaid-plan-response.dto.js';
import { PrepaidPlansService } from './prepaid-plans.service.js';

@ApiTags('prepaid-plans')
@Controller('organizations/:organizationSlug/prepaid-plans')
export class OrganizationPrepaidPlansController {
  constructor(private readonly prepaidPlansService: PrepaidPlansService) {}

  @Get()
  @AllowAnonymous()
  @ApiOperation({ summary: '查詢在這間門市可購買的預購券方案' })
  @ApiOkResponse({ type: PrepaidPlanListResponseDto })
  findAll(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<PrepaidPlanListResponseDto> {
    return this.prepaidPlansService.findForOrganization(organizationSlug);
  }

  @Post(':prepaidPlanId/orders')
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiHeader({
    description: '同一次結帳重試請帶同一把鍵，重送會回傳既有訂單',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({
    summary: '購買預購券：建立只含預購券、以信用卡付款的訂單（限會員）',
  })
  purchase(
    @Param('organizationSlug') organizationSlug: string,
    @Param('prepaidPlanId') prepaidPlanId: string,
    @Body() dto: CreatePrepaidPurchaseDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @I18nLang() lang: string,
    @Session() session: UserSession,
  ): Promise<CreateOrderResponseDto> {
    return this.prepaidPlansService.purchase(
      organizationSlug,
      prepaidPlanId,
      dto,
      session.user.id,
      toLanguage(lang),
      idempotencyKey,
    );
  }
}
