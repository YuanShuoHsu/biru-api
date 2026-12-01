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
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import { CreateMemberTierDto } from './dto/create-member-tier.dto.js';
import { MemberTierResponseDto } from './dto/member-tier-response.dto.js';
import { UpdateMemberTierDto } from './dto/update-member-tier.dto.js';
import { MemberTiersService } from './member-tiers.service.js';

@ApiTags('member-tiers')
@UseGuards(AdminGuard)
@Controller('member-tiers')
export class AdminMemberTiersController {
  constructor(private readonly memberTiersService: MemberTiersService) {}

  @Get()
  @ApiOperation({ summary: '全品牌的會員等級，依門檻由低到高' })
  @ApiOkResponse({ type: [MemberTierResponseDto] })
  findAll(): Promise<MemberTierResponseDto[]> {
    return this.memberTiersService.findAll();
  }

  @Post()
  @Audit('memberTier', { response: true })
  @ApiOperation({ summary: '建立會員等級' })
  create(@Body() dto: CreateMemberTierDto): Promise<MemberTierResponseDto> {
    return this.memberTiersService.create(dto);
  }

  @Patch(':memberTierId')
  @Audit('memberTier', { param: 'memberTierId' })
  @ApiOperation({ summary: '更新會員等級' })
  @ApiOkResponse({ type: MemberTierResponseDto })
  update(
    @Param('memberTierId') memberTierId: string,
    @Body() dto: UpdateMemberTierDto,
  ): Promise<MemberTierResponseDto> {
    return this.memberTiersService.update(memberTierId, dto);
  }

  @Delete(':memberTierId')
  @Audit('memberTier', { param: 'memberTierId' })
  @ApiOperation({ summary: '刪除會員等級' })
  remove(@Param('memberTierId') memberTierId: string): Promise<void> {
    return this.memberTiersService.remove(memberTierId);
  }
}
