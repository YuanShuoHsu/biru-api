import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import {
  Audit,
  type AuditIdSource,
  type AuditTarget,
} from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  CreatePartnerCodeDto,
  CreatePartnerDto,
  PartnerCodeDto,
  PartnerDto,
  PartnerResultsLinkDto,
  UpdatePartnerCodeDto,
  UpdatePartnerDto,
} from './dto/partner.dto.js';
import { PartnersService } from './partners.service.js';

const codeAudit = (
  source: { param: string } | { response: true },
): AuditTarget[] => [
  { resource: 'coupon', idSource: source satisfies AuditIdSource },
  {
    resource: 'partner',
    idSource: { column: 'couponId', ...source },
    via: { table: 'partnerCode', ownerColumn: 'partnerId' },
  },
];

@ApiTags('partners')
@UseGuards(AdminGuard)
@Controller('partners')
export class AdminPartnersController {
  constructor(private readonly partnersService: PartnersService) {}

  @Post()
  @Audit('partner', { response: true })
  @ApiOperation({ summary: '建立合作對象' })
  @ApiCreatedResponse({ type: PartnerDto })
  create(@Body() dto: CreatePartnerDto): Promise<PartnerDto> {
    return this.partnersService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: '查詢合作對象與合作碼' })
  @ApiOkResponse({ type: [PartnerDto] })
  findAll(): Promise<PartnerDto[]> {
    return this.partnersService.findAll();
  }

  @Get(':partnerId')
  @ApiOperation({ summary: '查詢單一合作對象' })
  @ApiOkResponse({ type: PartnerDto })
  findOne(@Param('partnerId') partnerId: string): Promise<PartnerDto> {
    return this.partnersService.findOne(partnerId);
  }

  @Patch(':partnerId')
  @Audit('partner', { param: 'partnerId' })
  @ApiOperation({ summary: '更新合作對象；換方案只影響之後的訂單' })
  @ApiOkResponse({ type: PartnerDto })
  update(
    @Param('partnerId') partnerId: string,
    @Body() dto: UpdatePartnerDto,
  ): Promise<PartnerDto> {
    return this.partnersService.update(partnerId, dto);
  }

  @Delete(':partnerId')
  @Audit('partner', { param: 'partnerId' })
  @ApiOperation({ summary: '刪除合作對象；還有合作碼時不能刪除' })
  remove(@Param('partnerId') partnerId: string): Promise<void> {
    return this.partnersService.remove(partnerId);
  }

  @Post(':partnerId/results-link')
  @Audit({
    action: 'update',
    idSource: { param: 'partnerId' },
    resource: 'partner',
  })
  @ApiOperation({ summary: '產生成效頁連結；舊連結立即失效' })
  @ApiCreatedResponse({ type: PartnerResultsLinkDto })
  createResultsLink(
    @Param('partnerId') partnerId: string,
  ): Promise<PartnerResultsLinkDto> {
    return this.partnersService.createResultsLink(partnerId);
  }

  @Delete(':partnerId/results-link')
  @Audit({
    action: 'update',
    idSource: { param: 'partnerId' },
    resource: 'partner',
  })
  @ApiOperation({ summary: '停用成效頁連結' })
  removeResultsLink(@Param('partnerId') partnerId: string): Promise<void> {
    return this.partnersService.removeResultsLink(partnerId);
  }

  @Post(':partnerId/codes')
  @Audit(...codeAudit({ response: true }))
  @ApiOperation({ summary: '新增合作碼；每位會員限用一次' })
  @ApiCreatedResponse({ type: PartnerCodeDto })
  createCode(
    @Param('partnerId') partnerId: string,
    @Body() dto: CreatePartnerCodeDto,
  ): Promise<PartnerCodeDto> {
    return this.partnersService.createCode(partnerId, dto);
  }

  @Patch(':partnerId/codes/:couponId')
  @Audit(...codeAudit({ param: 'couponId' }))
  @ApiOperation({ summary: '更新、停用或重新啟用合作碼' })
  @ApiOkResponse({ type: PartnerCodeDto })
  updateCode(
    @Param('partnerId') partnerId: string,
    @Param('couponId') couponId: string,
    @Body() dto: UpdatePartnerCodeDto,
  ): Promise<PartnerCodeDto> {
    return this.partnersService.updateCode(partnerId, couponId, dto);
  }

  @Delete(':partnerId/codes/:couponId')
  @Audit(...codeAudit({ param: 'couponId' }))
  @ApiOperation({ summary: '刪除合作碼；有人領取或使用過就只能停用' })
  removeCode(
    @Param('partnerId') partnerId: string,
    @Param('couponId') couponId: string,
  ): Promise<void> {
    return this.partnersService.removeCode(partnerId, couponId);
  }
}
