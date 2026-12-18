import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import {
  Audit,
  type AuditTarget,
} from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { OrganizationMember } from '../menus/decorators/roles.decorator.js';

import {
  ECPAY_MERCHANT_KINDS,
  type EcpayMerchantKind,
  EcpayMerchantsResponseDto,
  UpdateEcpayMerchantDto,
} from './dto/ecpay-merchants.dto.js';
import { EcpayMerchantsService } from './services/ecpay-merchants.service.js';

// 發票特店移除後仍保留統編那一列，指定 update 才會比對移除後的列，而不是當成整列刪除
const ECPAY_MERCHANT_AUDIT: AuditTarget[] = [
  {
    resource: 'organization',
    idSource: { column: 'organizationId', organization: true },
    via: { table: 'paymentMerchant', ownerColumn: 'organizationId' },
    action: 'update',
  },
  {
    resource: 'organization',
    idSource: { column: 'organizationId', organization: true },
    via: { table: 'invoiceSetting', ownerColumn: 'organizationId' },
    action: 'update',
  },
];

const KIND_PARAM = {
  name: 'kind',
  enum: ECPAY_MERCHANT_KINDS,
  enumName: 'EcpayMerchantKind',
};

@ApiTags('organizations')
@UseGuards(AdminGuard)
@Controller('organizations/:organizationId/ecpay-merchants')
export class EcpayMerchantsController {
  constructor(private readonly ecpayMerchantsService: EcpayMerchantsService) {}

  @Get()
  @ApiOperation({
    summary: '門市的綠界金流與發票特店設定（只回是否已設定與特店編號）',
  })
  @ApiOkResponse({ type: EcpayMerchantsResponseDto })
  get(
    @Param('organizationId') organizationId: string,
  ): Promise<EcpayMerchantsResponseDto> {
    return this.ecpayMerchantsService.merchants(organizationId);
  }

  @Put(':kind')
  @OrganizationMember('organizationId')
  @Audit(...ECPAY_MERCHANT_AUDIT)
  @ApiOperation({ summary: '設定門市的綠界金流或發票特店' })
  @ApiParam(KIND_PARAM)
  @ApiOkResponse({ type: EcpayMerchantsResponseDto })
  update(
    @Param('organizationId') organizationId: string,
    @Param('kind', new ParseEnumPipe(ECPAY_MERCHANT_KINDS))
    kind: EcpayMerchantKind,
    @Body() dto: UpdateEcpayMerchantDto,
  ): Promise<EcpayMerchantsResponseDto> {
    return this.ecpayMerchantsService.setMerchant(organizationId, kind, dto);
  }

  @Delete(':kind')
  @OrganizationMember('organizationId')
  @Audit(...ECPAY_MERCHANT_AUDIT)
  @ApiOperation({
    summary: '移除門市的綠界金流或發票特店（發票保留統編與稅籍日期）',
  })
  @ApiParam(KIND_PARAM)
  @ApiOkResponse({ type: EcpayMerchantsResponseDto })
  remove(
    @Param('organizationId') organizationId: string,
    @Param('kind', new ParseEnumPipe(ECPAY_MERCHANT_KINDS))
    kind: EcpayMerchantKind,
  ): Promise<EcpayMerchantsResponseDto> {
    return this.ecpayMerchantsService.removeMerchant(organizationId, kind);
  }
}
