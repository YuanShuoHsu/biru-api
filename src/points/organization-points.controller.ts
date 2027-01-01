import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { AdjustPointsDto } from './dto/adjust-points.dto.js';
import { OrganizationPointTransactionQueryDto } from './dto/organization-point-transaction-query.dto.js';
import {
  OrganizationPointTransactionDto,
  OrganizationPointTransactionListResponseDto,
  PointAdjustmentLimitDto,
} from './dto/points-response.dto.js';
import { PointsService } from './points.service.js';

@ApiTags('points')
@Controller('organizations/:organizationSlug/point-transactions')
export class OrganizationPointsController {
  constructor(private readonly pointsService: PointsService) {}

  @Get()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢本店發出與收回的貓罐頭明細' })
  @ApiOkResponse({ type: OrganizationPointTransactionListResponseDto })
  findAll(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: OrganizationPointTransactionQueryDto,
  ): Promise<OrganizationPointTransactionListResponseDto> {
    return this.pointsService.findAllForOrganization(organizationSlug, query);
  }

  @Get('adjustment-limit')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({
    summary: '查詢目前使用者在本店對同一會員每日可補發或扣除貓罐頭的合計上限',
  })
  @ApiParam({ name: 'organizationSlug', type: String })
  @ApiOkResponse({ type: PointAdjustmentLimitDto })
  getAdjustmentLimit(
    @OrganizationId() organizationId: string,
    @Req() req: AuthRequest,
  ): Promise<PointAdjustmentLimitDto> {
    return this.pointsService.getAdjustmentLimit(
      organizationId,
      req.memberRole!,
    );
  }

  @Post('adjustments')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit('pointTransaction', { response: true })
  @ApiOperation({
    summary:
      '為本店顧客（在本店有已付款訂單或貓罐頭明細）手動補發或扣除貓罐頭，其他 email 與不存在的一樣回 404；扣除只扣本店發出且未過期的剩餘貓罐頭；同一會員在本店當日合計超過 adjustment-limit 的貓罐頭只有 owner 能做',
  })
  @ApiCreatedResponse({ type: OrganizationPointTransactionDto })
  adjust(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: AdjustPointsDto,
    @Session() session: UserSession,
    @Req() req: AuthRequest,
  ): Promise<OrganizationPointTransactionDto> {
    return this.pointsService.adjustForOrganization(
      organizationSlug,
      dto,
      session.user.id,
      req.memberRole!,
    );
  }
}
