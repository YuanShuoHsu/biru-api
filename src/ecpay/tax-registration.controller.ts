import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';

import { TaxRegistrationDto } from './dto/tax-registration.dto.js';
import { EcpayMerchantsService } from './services/ecpay-merchants.service.js';

@ApiTags('organizations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/tax-registration')
export class TaxRegistrationController {
  constructor(private readonly ecpayMerchantsService: EcpayMerchantsService) {}

  @Get()
  @Roles({ taxRegistration: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '門市的統一編號與稅籍停業、復業、註銷日期' })
  @ApiOkResponse({ type: TaxRegistrationDto })
  get(@OrganizationId() organizationId: string): Promise<TaxRegistrationDto> {
    return this.ecpayMerchantsService.taxRegistration(organizationId);
  }

  @Put()
  @Roles({ taxRegistration: ['update'] }, 'organizationSlug')
  @Audit({
    resource: 'organization',
    idSource: { column: 'organizationId', organization: true },
    via: { table: 'invoiceSetting', ownerColumn: 'organizationId' },
  })
  @ApiOperation({ summary: '設定門市的統一編號與稅籍停業、復業、註銷日期' })
  @ApiOkResponse({ type: TaxRegistrationDto })
  update(
    @OrganizationId() organizationId: string,
    @Body() body: TaxRegistrationDto,
  ): Promise<TaxRegistrationDto> {
    return this.ecpayMerchantsService.setTaxRegistration(organizationId, body);
  }
}
