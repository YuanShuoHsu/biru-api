import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Roles } from '../menus/decorators/roles.decorator.js';

import { PromotionListResponseDto } from './dto/promotion-response.dto.js';
import { PromotionsService } from './promotions.service.js';

@ApiTags('promotions')
@Controller('organizations/:organizationSlug/promotions')
export class OrganizationPromotionsController {
  constructor(private readonly promotionsService: PromotionsService) {}

  @Get()
  @Roles({ promotion: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢本店適用的自動促銷列表' })
  @ApiOkResponse({ type: PromotionListResponseDto })
  findAll(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<PromotionListResponseDto> {
    return this.promotionsService.findAllForOrganization(organizationSlug);
  }
}
